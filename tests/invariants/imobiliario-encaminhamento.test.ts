/**
 * O ENCAMINHAMENTO AO CORRETOR — a ferramenta `crm_encaminhar_ao_corretor`
 * contra o banco real (ticket M06 de docs/imobiliario/tickets.md).
 *
 * O handler roda com o `SupabaseClient` feito de `pg` de verdade
 * (`tests/pg-como-supabase.ts`), como o turno do agente o chamaria. O rodízio e
 * o corretor fixo são os do Deskcomm (a ferramenta de passagem para humano e a
 * regra de distribuição do número), medidos aqui pelo efeito: quem ficou dono
 * de cada conversa.
 *
 * A única peça substituída é `triggerHandoff`, a FRONTEIRA que avisa o cliente
 * pelo WhatsApp, transmite para a fila em tempo real e cala a IA — o mesmo
 * corte que `tests/unit/mcp-handoff-assignment.test.ts` faz. Aqui se mede que a
 * passagem foi pedida para a conversa certa; o que ela faz por dentro tem os
 * testes dela.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ai/handoff/orchestrator", () => ({
  triggerHandoff: vi.fn(async () => ({ triggered: true, reason: "requested_human", entrega: null })),
}));

import { triggerHandoff } from "@/lib/ai/handoff/orchestrator";
import { crmEncaminharAoCorretor } from "@/lib/mcp/tools/encaminhamento";
import type { McpContext } from "@/lib/mcp/types";

import { pgComoSupabase } from "../pg-como-supabase";

if (!process.env.TEST_DB_CONTAINER) throw new Error("Esta prova exige o Postgres efêmero de test:db.");
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 2,
  statement_timeout: 5000,
});
const db = pgComoSupabase(pool);

const a = randomUUID();
const b = randomUUID();
// Ordenados: no rodízio, quem nunca recebeu empata e o desempate é o id.
const corretores = [randomUUID(), randomUUID(), randomUUID()].sort();
const corretorB = randomUUID();
const canalRodizio = randomUUID();
const canalFixo = randomUUID();
const canalB = randomUUID();
let funil = "";
let etapa = "";

const liaA = randomUUID();
const liaB = randomUUID();

function contexto(org: string, contato: string): McpContext {
  const agente = org === a ? liaA : liaB;
  return {
    organizationId: org,
    contatoDoTurno: contato,
    role: "ai_operator",
    actor: { type: "ai_agent", id: agente, agent_id: agente, role: "ai_operator" },
    apiTokenId: randomUUID(),
    requestId: randomUUID(),
    supabase: db,
  };
}

let telefones = 0;

/** Um cliente novo falando com a Lia: contato, conversa no número e negócio aberto. */
async function cliente(org: string, canal: string, nome: string) {
  const contato = randomUUID();
  const conversa = randomUUID();
  const lead = randomUUID();
  telefones += 1;
  await pool.query("insert into contacts(id,organization_id,display_name,phone_number) values($1,$2,$3,$4)", [
    contato, org, nome, `+55519${String(telefones).padStart(8, "0")}`,
  ]);
  await pool.query(
    "insert into conversations(id,organization_id,contact_id,channel_session_id,status) values($1,$2,$3,$4,'ai_handling')",
    [conversa, org, contato, canal],
  );
  if (org === a) {
    await pool.query("insert into crm_leads(id,organization_id,pipeline_id,stage_id,contact_id,title) values($1,$2,$3,$4,$5,$6)", [
      lead, org, funil, etapa, contato, nome,
    ]);
  }
  return { contato, conversa, lead };
}

const COMPRA = { tipo: "compra", nome: "Maria Souza", prazo: "até 3 meses", financiamento: "sim", visita: "sábado de manhã" } as const;

async function dono(conversa: string): Promise<string | null> {
  const { rows } = await pool.query("select assigned_to_user_id from conversations where id=$1", [conversa]);
  return rows[0]?.assigned_to_user_id ?? null;
}

beforeAll(async () => {
  await pool.query("select public.fn_imobiliario_provisionar()");
  await pool.query("insert into modulos_instalados(modulo,estado) values('imobiliario','ativo') on conflict (modulo) do update set estado='ativo'");
  for (const [org, slug] of [[a, "encaminha-a"], [b, "encaminha-b"]] as const) {
    await pool.query(
      "insert into organizations(id,slug,legal_name,display_name,timezone) values($1,$2,'Imob QA','Imob QA','America/Sao_Paulo')",
      [org, slug],
    );
  }
  await pool.query("insert into ai_agents(id,organization_id,name,system_prompt) values($1,$2,'Lia','.'),($3,$4,'Lia','.')", [liaA, a, liaB, b]);
  for (const [i, id] of corretores.entries()) {
    await pool.query("insert into auth.users(id,email) values($1,$2)", [id, `corretor${i}@encaminha.invariant.test`]);
    await pool.query("insert into user_organizations(user_id,organization_id,role,accepted_at,whatsapp_e164) values($1,$2,'agent',now(),$3)", [
      id, a, `+555190000000${i}`,
    ]);
    await pool.query("insert into attendant_availability(organization_id,user_id,is_available,online_any_time) values($1,$2,true,true)", [a, id]);
  }
  await pool.query("insert into auth.users(id,email) values($1,'corretor@encaminha-b.invariant.test')", [corretorB]);
  await pool.query("insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,'agent',now())", [corretorB, b]);
  for (const [canal, org, nome] of [[canalRodizio, a, "rodizio"], [canalFixo, a, "fixo"], [canalB, b, "b"]] as const) {
    await pool.query(
      "insert into channel_sessions(id,organization_id,waha_session_name,webhook_secret_encrypted) values($1,$2,$3,decode('00','hex'))",
      [canal, org, `encaminha-${nome}`],
    );
  }
  // Corretor fixo: a regra do número entrega tudo ao segundo corretor.
  const politica = randomUUID();
  await pool.query("insert into channel_routing_policies(id,organization_id,channel_session_id) values($1,$2,$3)", [politica, a, canalFixo]);
  await pool.query("insert into channel_routing_responsibles(organization_id,policy_id,user_id) values($1,$2,$3)", [a, politica, corretores[1]]);

  funil = randomUUID();
  etapa = randomUUID();
  await pool.query("insert into crm_pipelines(id,organization_id,name,slug) values($1,$2,'Imobiliário','imobiliario')", [funil, a]);
  await pool.query("insert into crm_stages(id,organization_id,pipeline_id,name,slug,position) values($1,$2,$3,'Novo','novo',1)", [etapa, a, funil]);
});

beforeEach(() => {
  vi.mocked(triggerHandoff).mockClear();
});

afterAll(async () => {
  await pool.end();
});

describe("crm_encaminhar_ao_corretor", () => {
  it("rodízio: 3 leads seguidos vão para 3 corretores diferentes, na ordem", async () => {
    const clientes = [
      await cliente(a, canalRodizio, "Cliente 1"),
      await cliente(a, canalRodizio, "Cliente 2"),
      await cliente(a, canalRodizio, "Cliente 3"),
    ];

    for (const c of clientes) await crmEncaminharAoCorretor.handler({ ...COMPRA }, contexto(a, c.contato));

    expect(await Promise.all(clientes.map((c) => dono(c.conversa)))).toEqual(corretores);
  });

  it("corretor fixo: com a regra do número apontando um corretor, todos os leads vão para ele", async () => {
    const primeiro = await cliente(a, canalFixo, "Fixo 1");
    const segundo = await cliente(a, canalFixo, "Fixo 2");

    await crmEncaminharAoCorretor.handler({ ...COMPRA }, contexto(a, primeiro.contato));
    await crmEncaminharAoCorretor.handler({ ...COMPRA }, contexto(a, segundo.contato));

    expect([await dono(primeiro.conversa), await dono(segundo.conversa)]).toEqual([corretores[1], corretores[1]]);
  });

  it("pede a passagem para humano da conversa do cliente (é ela que cala a Lia)", async () => {
    const c = await cliente(a, canalRodizio, "Calar");

    await crmEncaminharAoCorretor.handler({ ...COMPRA }, contexto(a, c.contato));

    expect(vi.mocked(triggerHandoff).mock.calls.map(([e]) => e.conversationId)).toEqual([c.conversa]);
  });

  it("proprietário que quer anunciar vira encaminhamento de captação, com endereço, tipo, finalidade e valor", async () => {
    const c = await cliente(a, canalRodizio, "Proprietário");
    const captacao = { endereco: "Rua das Flores, 120 - Centro, Gravataí", tipo: "apartamento", finalidade: "venda", valor_cents: 52_000_000 } as const;

    await crmEncaminharAoCorretor.handler({ tipo: "captacao", nome: "João Lima", captacao }, contexto(a, c.contato));

    const { rows } = await pool.query("select tipo, lead_id, dados from imoveis_encaminhamentos where contact_id=$1", [c.contato]);
    expect(rows).toEqual([{ tipo: "captacao", lead_id: c.lead, dados: { nome: "João Lima", captacao } }]);
  });

  it("o encaminhamento aparece no histórico do lead e no log de auditoria", async () => {
    const c = await cliente(a, canalRodizio, "Histórico");

    await crmEncaminharAoCorretor.handler({ ...COMPRA }, contexto(a, c.contato));

    const { rows: [enc] } = await pool.query("select id from imoveis_encaminhamentos where contact_id=$1", [c.contato]);
    const { rows: atividades } = await pool.query("select type from crm_lead_activities where lead_id=$1", [c.lead]);
    const { rows: auditoria } = await pool.query(
      "select action, resource_type from api_audit_log where organization_id=$1 and resource_id=$2",
      [a, enc.id],
    );
    expect(atividades.map((r) => r.type)).toContain("imovel_encaminhado");
    expect(auditoria).toEqual([{ action: "imobiliario.lead_encaminhado", resource_type: "imoveis_encaminhamento" }]);
  });

  it("põe na fila o envio do resumo ao corretor", async () => {
    const c = await cliente(a, canalRodizio, "Resumo");

    await crmEncaminharAoCorretor.handler({ ...COMPRA }, contexto(a, c.contato));

    const { rows: [enc] } = await pool.query("select id from imoveis_encaminhamentos where contact_id=$1", [c.contato]);
    const { rows } = await pool.query("select organization_id from event_log where event_type='imobiliario.resumo_ao_corretor' and entity_id=$1", [enc.id]);
    expect(rows).toEqual([{ organization_id: a }]);
  });

  it("com o módulo suspenso, recusa e não encaminha", async () => {
    const c = await cliente(a, canalRodizio, "Suspenso");
    await pool.query("update modulos_instalados set estado='suspenso' where modulo='imobiliario'");
    try {
      const r = await crmEncaminharAoCorretor.handler({ ...COMPRA }, contexto(a, c.contato));

      expect(r).toMatchObject({ error: expect.stringContaining("imobiliário") });
      expect(await dono(c.conversa)).toBeNull();
      expect(vi.mocked(triggerHandoff)).not.toHaveBeenCalled();
    } finally {
      await pool.query("update modulos_instalados set estado='ativo' where modulo='imobiliario'");
    }
  });
});

describe("migration 9725", () => {
  it("está espelhada no baseline (a provisionadora e o reaplicar finais moram no espelho da 9726, M07)", () => {
    const nome = readdirSync("supabase/migrations").find((f) => f.endsWith("_9725_imoveis_encaminhamentos.sql"));
    const corpo = readFileSync(`supabase/migrations/${nome}`, "utf8").split("\n").slice(1).join("\n");
    const provisionadora = corpo.indexOf("-- ── A provisionadora, agora com o encaminhamento");
    expect(provisionadora).toBeGreaterThan(0);

    // Os gatilhos do encaminhamento e da configuração seguem no espelho da 9725, inteiros.
    expect(readFileSync("supabase/baseline.sql", "utf8")).toContain(corpo.slice(0, provisionadora).trimEnd());
  });
});

describe("imoveis_encaminhamentos pela sessão (RLS)", () => {
  async function comoUsuario<T>(usuario: string, sql: string, params: unknown[] = []): Promise<T[]> {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role authenticated");
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: usuario })]);
      const { rows } = await c.query(sql, params);
      return rows as T[];
    } finally {
      await c.query("rollback");
      c.release();
    }
  }

  it("o corretor lê os encaminhamentos da própria imobiliária e nenhum da outra", async () => {
    const deA = await cliente(a, canalRodizio, "RLS A");
    const deB = await cliente(b, canalB, "RLS B");
    await crmEncaminharAoCorretor.handler({ ...COMPRA }, contexto(a, deA.contato));
    await crmEncaminharAoCorretor.handler({ ...COMPRA }, contexto(b, deB.contato));

    const orgs = await comoUsuario<{ organization_id: string }>(corretores[0]!, "select distinct organization_id from imoveis_encaminhamentos");

    expect(orgs.map((o) => o.organization_id)).toEqual([a]);
  });

  it("ninguém grava encaminhamento pela sessão: quem grava é a ferramenta, no servidor", async () => {
    const c = await cliente(a, canalRodizio, "Sessão");

    await expect(
      comoUsuario(
        corretores[0]!,
        "insert into imoveis_encaminhamentos(organization_id,contact_id,tipo,dados,enviar_em) values($1,$2,'compra','{}',now())",
        [a, c.contato],
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
});
