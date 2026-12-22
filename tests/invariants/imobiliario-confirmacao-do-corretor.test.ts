/**
 * A CONFIRMAÇÃO DO CORRETOR — o "ok" que chega pelo WhatsApp, contra o banco
 * real (ticket M07 de docs/imobiliario/tickets.md).
 *
 * Roda com o `SupabaseClient` feito de `pg` de verdade, chamando a mesma função
 * que os três ingestores chamam antes de criar contato e conversa.
 *
 * O que se mede: o "ok" do corretor confirma o encaminhamento e move o negócio
 * para Em atendimento, sem virar contato nem conversa; qualquer outra mensagem
 * dele segue o caminho normal; o "ok" de uma imobiliária não confirma o
 * encaminhamento de outra.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { consumirConfirmacaoDoCorretor } from "@/lib/imoveis/confirmacao-do-corretor";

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
const corretor = randomUUID();
const canalA = randomUUID();
const canalB = randomUUID();
const contato = randomUUID();
const conversa = randomUUID();
const lead = randomUUID();
const etapaNovo = randomUUID();
const etapaEmAtendimento = randomUUID();
const WHATSAPP_DO_CORRETOR = "+5551991234567";

async function encaminhamentoAguardandoOk(): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `insert into imoveis_encaminhamentos(id,organization_id,contact_id,lead_id,conversation_id,tipo,dados,enviar_em,
       corretor_user_id,canal_session_id,resumo_enviado_em)
     values($1,$2,$3,$4,$5,'compra','{}',now(),$6,$7,now())`,
    [id, a, contato, lead, conversa, corretor, canalA],
  );
  return id;
}

function mensagem(texto: string, extra: { org?: string; canal?: string; telefone?: string } = {}) {
  return {
    organizationId: extra.org ?? a,
    channelSessionId: extra.canal ?? canalA,
    identidade: { kind: "phone", phone: extra.telefone ?? WHATSAPP_DO_CORRETOR, lid: null },
    texto,
  };
}

beforeAll(async () => {
  await pool.query("select public.fn_imobiliario_provisionar()");
  await pool.query("insert into modulos_instalados(modulo,estado) values('imobiliario','ativo') on conflict (modulo) do update set estado='ativo'");
  for (const [org, slug] of [[a, "confirma-a"], [b, "confirma-b"]] as const) {
    await pool.query(
      "insert into organizations(id,slug,legal_name,display_name,timezone) values($1,$2,'Imob QA','Imob QA','America/Sao_Paulo')",
      [org, slug],
    );
  }
  await pool.query("insert into auth.users(id,email) values($1,'corretor@confirma.invariant.test')", [corretor]);
  await pool.query("insert into user_organizations(user_id,organization_id,role,accepted_at,whatsapp_e164) values($1,$2,'agent',now(),$3)", [corretor, a, WHATSAPP_DO_CORRETOR]);
  for (const [canal, org, nome] of [[canalA, a, "a"], [canalB, b, "b"]] as const) {
    await pool.query(
      "insert into channel_sessions(id,organization_id,waha_session_name,status,webhook_secret_encrypted) values($1,$2,$3,'WORKING',decode('00','hex'))",
      [canal, org, `confirma-${nome}`],
    );
  }
  await pool.query("insert into contacts(id,organization_id,display_name,phone_number) values($1,$2,'Maria Souza','+5551999998888')", [contato, a]);
  await pool.query("insert into conversations(id,organization_id,contact_id,channel_session_id,status,assigned_to_user_id) values($1,$2,$3,$4,'open',$5)", [conversa, a, contato, canalA, corretor]);
  const funil = randomUUID();
  await pool.query("insert into crm_pipelines(id,organization_id,name,slug) values($1,$2,'Imobiliário','imobiliario')", [funil, a]);
  await pool.query("insert into crm_stages(id,organization_id,pipeline_id,name,slug,position) values($1,$2,$3,'Novo','novo',1)", [etapaNovo, a, funil]);
  await pool.query("insert into crm_stages(id,organization_id,pipeline_id,name,slug,position) values($1,$2,$3,'Em atendimento','em_atendimento',2)", [etapaEmAtendimento, a, funil]);
  await pool.query("insert into crm_leads(id,organization_id,pipeline_id,stage_id,contact_id,title) values($1,$2,$3,$4,$5,'Maria')", [lead, a, funil, etapaNovo, contato]);
});

beforeEach(async () => {
  await pool.query("delete from imoveis_encaminhamentos where organization_id=$1", [a]);
  await pool.query("update crm_leads set stage_id=$2 where id=$1", [lead, etapaNovo]);
});

afterAll(async () => {
  await pool.end();
});

describe("o 'ok' do corretor", () => {
  it("confirma o encaminhamento e move o negócio para Em atendimento", async () => {
    const id = await encaminhamentoAguardandoOk();

    const consumiu = await consumirConfirmacaoDoCorretor(db, mensagem("Ok!"));

    expect(consumiu).toBe(true);
    const enc = await pool.query("select confirmado_em is not null as confirmado from imoveis_encaminhamentos where id=$1", [id]);
    expect(enc.rows).toEqual([{ confirmado: true }]);
    const neg = await pool.query("select stage_id from crm_leads where id=$1", [lead]);
    expect(neg.rows).toEqual([{ stage_id: etapaEmAtendimento }]);
  });

  it("aparece no histórico do negócio e na auditoria, com quem confirmou", async () => {
    const id = await encaminhamentoAguardandoOk();

    await consumirConfirmacaoDoCorretor(db, mensagem("ok"));

    const atividade = await pool.query(
      "select performed_by_user_id from crm_lead_activities where lead_id=$1 and type='corretor_confirmou' and source_id=$2",
      [lead, id],
    );
    expect(atividade.rows).toEqual([{ performed_by_user_id: corretor }]);
    const auditoria = await pool.query(
      "select actor_user_id, resource_id from api_audit_log where organization_id=$1 and action='imobiliario.corretor_confirmou' and resource_id=$2",
      [a, id],
    );
    expect(auditoria.rows).toEqual([{ actor_user_id: corretor, resource_id: id }]);
  });

  it("outra mensagem do corretor não é consumida: segue o caminho normal", async () => {
    const id = await encaminhamentoAguardandoOk();

    const consumiu = await consumirConfirmacaoDoCorretor(db, mensagem("ok, mas hoje não consigo"));

    expect(consumiu).toBe(false);
    const enc = await pool.query("select confirmado_em from imoveis_encaminhamentos where id=$1", [id]);
    expect(enc.rows).toEqual([{ confirmado_em: null }]);
  });

  it("'ok' sem resumo esperando confirmação não é consumido", async () => {
    const consumiu = await consumirConfirmacaoDoCorretor(db, mensagem("ok"));

    expect(consumiu).toBe(false);
  });

  it("o 'ok' que chega pelo número de outra imobiliária não confirma este encaminhamento", async () => {
    const id = await encaminhamentoAguardandoOk();

    const consumiu = await consumirConfirmacaoDoCorretor(db, mensagem("ok", { org: b, canal: canalB }));

    expect(consumiu).toBe(false);
    const enc = await pool.query("select confirmado_em from imoveis_encaminhamentos where id=$1", [id]);
    expect(enc.rows).toEqual([{ confirmado_em: null }]);
  });

  it("o corretor cadastrado sem o nono dígito também confirma", async () => {
    const id = await encaminhamentoAguardandoOk();

    const consumiu = await consumirConfirmacaoDoCorretor(db, mensagem("ok", { telefone: "+555191234567" }));

    expect(consumiu).toBe(true);
    const enc = await pool.query("select confirmado_em is not null as confirmado from imoveis_encaminhamentos where id=$1", [id]);
    expect(enc.rows).toEqual([{ confirmado: true }]);
  });
});

describe("o número do corretor não é copiado", () => {
  it("o encaminhamento não guarda telefone: o 'ok' é reconhecido pelo perfil do membro", async () => {
    const { rows } = await pool.query(
      "select column_name from information_schema.columns where table_schema='public' and table_name='imoveis_encaminhamentos' and column_name ~ '(whatsapp|phone|telefone)'",
    );
    expect(rows).toEqual([]);
  });

  it("o corretor que trocou o WhatsApp no perfil confirma pelo número novo", async () => {
    await encaminhamentoAguardandoOk();
    await pool.query("update user_organizations set whatsapp_e164='+5551987654321' where user_id=$1 and organization_id=$2", [corretor, a]);
    try {
      const pelaAntiga = await consumirConfirmacaoDoCorretor(db, mensagem("ok"));
      const pelaNova = await consumirConfirmacaoDoCorretor(db, mensagem("ok", { telefone: "+5551987654321" }));

      expect([pelaAntiga, pelaNova]).toEqual([false, true]);
    } finally {
      await pool.query("update user_organizations set whatsapp_e164=$3 where user_id=$1 and organization_id=$2", [corretor, a, WHATSAPP_DO_CORRETOR]);
    }
  });
});

describe("migration 9726", () => {
  it("está espelhada no baseline: o cabeçalho fica, e a provisionadora dela deu lugar à da 9727 (M04)", () => {
    const nome = readdirSync("supabase/migrations").find((f) => f.endsWith("_9726_imoveis_confirmacao_do_corretor.sql"));
    const m07 = readFileSync(`supabase/migrations/${nome}`, "utf8");
    const baseline = readFileSync("supabase/baseline.sql", "utf8");

    // A 9726 é só a provisionadora: tudo o que ela trazia (repasse, "ok" e a
    // LGPD do módulo) segue dentro da provisionadora da 9727, que o espelho da
    // 9727 confere inteira (`imobiliario-importacao.test.ts`).
    const cabecalho = m07.slice(m07.indexOf("\n") + 1, m07.indexOf("-- ── A provisionadora")).trimEnd();
    expect(baseline).toContain(`-- Espelho de supabase/migrations/${nome}.\n${cabecalho}`);
    for (const trecho of [
      "add column if not exists repasse_ligado boolean not null default false",
      "add column if not exists prazo_do_ok_minutos integer not null default 15",
      "imoveis_encaminhamentos_aguardando_ok_idx",
      "('imobiliario', 'imoveis_encaminhamentos', 'organization_id = $1 and contact_id = $2', array['dados']",
    ]) {
      expect(baseline).toContain(trecho);
    }
  });
});