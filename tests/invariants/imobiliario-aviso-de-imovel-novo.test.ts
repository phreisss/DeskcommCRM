/**
 * O IMÓVEL NOVO PARA LEADS ANTIGOS — contra o banco real (ticket M08 de
 * docs/imobiliario/tickets.md).
 *
 * Roda com o `SupabaseClient` feito de `pg` de verdade. O que se mede aqui é o
 * CASAMENTO: o imóvel que entra (pela tela ou pela planilha do M04) emite
 * `imobiliario.imovel_novo` por gatilho, e o consumidor põe na fila o aviso de
 * cada lead antigo cuja última busca gravada (M05) combina — e de mais ninguém.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { createSupabaseAvisoDb, type TransporteDoAviso } from "@/lib/escalacao/aviso-ao-suporte";
import { respostaAoCorretor } from "@/lib/imoveis/aviso-de-imovel-novo";
import {
  casarImovelNovo,
  enviarAvisoDeImovelNovo,
  registrarRespostaAoAviso,
  type DepsDoEnvio,
} from "@/lib/imoveis/aviso-de-imovel-novo.servidor";
import { importarPlanilhaDeImoveis } from "@/lib/imoveis/importacao";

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
const gestorA = randomUUID();
const corretorA = randomUUID();
const canalA = randomUUID();
const canalB = randomUUID();
const funis: Record<string, { funil: string; etapa: string }> = {};
const AGORA = new Date();
const DIA = 24 * 60 * 60 * 1000;

const BUSCA_CASA = { cidade: "Gravataí", finalidade: "venda", tipo: "casa", preco_max_cents: 40_000_000, quartos_min: 3 };

function deps() {
  return { supabase: db, clock: () => AGORA };
}

/** Um cliente com negócio, conversa e a busca gravada pela Lia. */
async function cliente(
  org: string,
  extra: {
    status?: "open" | "lost" | "won";
    ultimaMensagemHaDias?: number | null;
    busca?: Record<string, unknown>;
    bloqueado?: boolean;
    recusouMarketing?: boolean;
    dono?: string | null;
  } = {},
) {
  const contato = randomUUID();
  const lead = randomUUID();
  const telefone = `+55519${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
  await pool.query(
    "insert into contacts(id,organization_id,display_name,phone_number,is_blocked,consent) values($1,$2,'Marina Souza',$3,$4,$5)",
    [contato, org, telefone, extra.bloqueado ?? false, extra.recusouMarketing ? { marketing: { declined_at: AGORA.toISOString() } } : {}],
  );
  const status = extra.status ?? "lost";
  const { funil, etapa } = funis[org]!;
  await pool.query(
    `insert into crm_leads(id,organization_id,pipeline_id,stage_id,contact_id,title,status,closed_at,lost_reason,owner_kind,owner_user_id)
     values($1,$2,$3,$4,$5,'Marina',$6,$7,$8,$9,$10)`,
    [
      lead, org, funil, etapa, contato, status,
      status === "open" ? null : AGORA.toISOString(),
      status === "lost" ? "no_response" : null,
      extra.dono ? "user" : null,
      extra.dono ?? null,
    ],
  );
  const ultima = extra.ultimaMensagemHaDias === undefined ? 60 : extra.ultimaMensagemHaDias;
  await pool.query(
    "insert into conversations(id,organization_id,contact_id,channel_session_id,status,last_message_at) values($1,$2,$3,$4,'closed',$5)",
    [randomUUID(), org, contato, org === a ? canalA : canalB, ultima === null ? null : new Date(AGORA.getTime() - ultima * DIA).toISOString()],
  );
  await pool.query(
    "insert into imoveis_buscas(organization_id,contact_id,lead_id,criterios,codigos_oferecidos) values($1,$2,$3,$4,'{}')",
    [org, contato, lead, extra.busca ?? BUSCA_CASA],
  );
  return { contato, lead };
}

/** Um imóvel entrando pelo insert de sempre; devolve o evento que o gatilho emitiu. */
async function imovelNovo(org: string, extra: { preco_cents?: number; quartos?: number; cidade?: string } = {}) {
  const id = randomUUID();
  await pool.query(
    "insert into catalog_products(id,organization_id,codigo,nome,preco_cents,controla_estoque,ativo,fotos) values($1,$2,$3,'Casa com pátio',$4,false,true,'{}')",
    [id, org, `N-${id.slice(0, 6)}`, extra.preco_cents ?? 38_000_000],
  );
  await pool.query(
    "insert into imoveis_detalhes(product_id,organization_id,finalidade,tipo,cidade,bairro,quartos,status) values($1,$2,'venda','casa',$3,'Centro',$4,'disponivel')",
    [id, org, extra.cidade ?? "Gravataí", extra.quartos ?? 3],
  );
  return { id, evento: await eventoDoImovel(id) };
}

async function eventoDoImovel(productId: string): Promise<EventRow> {
  const { rows } = await pool.query(
    "select id, organization_id, event_type, entity_kind, entity_id, payload, metadata from event_log where event_type='imobiliario.imovel_novo' and entity_id=$1",
    [productId],
  );
  if (rows.length !== 1) throw new Error(`esperava 1 evento do imóvel ${productId}, veio ${rows.length}`);
  return { ...rows[0], consumed_by: [], attempts: 0 } as EventRow;
}

async function avisosDe(contato: string) {
  const { rows } = await pool.query(
    "select product_id, lead_id, corretor_user_id, status, motivo from imoveis_avisos where contact_id=$1 order by created_at",
    [contato],
  );
  return rows;
}

async function ligar(org: string, ligado = true, prazoDias = 30) {
  await pool.query(
    `insert into imobiliario_configuracoes(organization_id,aviso_imovel_novo_ligado,aviso_imovel_novo_prazo_dias) values($1,$2,$3)
     on conflict (organization_id) do update set aviso_imovel_novo_ligado=excluded.aviso_imovel_novo_ligado, aviso_imovel_novo_prazo_dias=excluded.aviso_imovel_novo_prazo_dias`,
    [org, ligado, prazoDias],
  );
}

beforeAll(async () => {
  await pool.query("select public.fn_imobiliario_provisionar()");
  await pool.query("insert into modulos_instalados(modulo,estado) values('imobiliario','ativo') on conflict (modulo) do update set estado='ativo'");
  for (const [org, slug, canal] of [[a, "aviso-a", canalA], [b, "aviso-b", canalB]] as const) {
    await pool.query("insert into organizations(id,slug,legal_name,display_name,timezone) values($1,$2,'Imob QA','Imob QA','America/Sao_Paulo')", [org, slug]);
    await pool.query(
      "insert into channel_sessions(id,organization_id,waha_session_name,status,webhook_secret_encrypted) values($1,$2,$3,'WORKING',decode('00','hex'))",
      [canal, org, slug],
    );
    const funil = randomUUID();
    const etapa = randomUUID();
    await pool.query("insert into crm_pipelines(id,organization_id,name,slug) values($1,$2,'Imobiliário','imobiliario')", [funil, org]);
    await pool.query("insert into crm_stages(id,organization_id,pipeline_id,name,slug,position) values($1,$2,$3,'Novo','novo',1)", [etapa, org, funil]);
    funis[org] = { funil, etapa };
  }
  for (const [user, email, role] of [[gestorA, "gestor@aviso.invariant.test", "manager"], [corretorA, "corretor@aviso.invariant.test", "agent"]] as const) {
    await pool.query("insert into auth.users(id,email) values($1,$2)", [user, email]);
    await pool.query("insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,$3,now())", [user, a, role]);
  }
});

beforeEach(async () => {
  await pool.query("delete from imoveis_avisos where organization_id in ($1,$2)", [a, b]);
  await pool.query("delete from imoveis_buscas where organization_id in ($1,$2)", [a, b]);
  await ligar(a);
  await ligar(b);
});

afterAll(async () => {
  await pool.end();
});

describe("o imóvel que entra emite o evento", () => {
  it("cadastrar emite imobiliario.imovel_novo uma vez; editar não emite de novo", async () => {
    const { id } = await imovelNovo(a);
    await pool.query("update imoveis_detalhes set quartos=4 where product_id=$1", [id]);

    const { rows } = await pool.query(
      "select count(*)::int as n from event_log where event_type='imobiliario.imovel_novo' and entity_id=$1 and organization_id=$2",
      [id, a],
    );
    expect(rows).toEqual([{ n: 1 }]);
  });
});

describe("casarImovelNovo", () => {
  it("imóvel compatível com a busca de um lead Perdido põe o aviso na fila dele, e só dele", async () => {
    const marina = await cliente(a);
    const outro = await cliente(a, { busca: { cidade: "Canoas", tipo: "apartamento" } });
    const { id, evento } = await imovelNovo(a);

    const r = await casarImovelNovo(deps(), evento);

    expect({ status: r.status, detail: r.detail }).toEqual({ status: "ok", detail: "enfileirados=1" });
    expect(await avisosDe(marina.contato)).toEqual([
      { product_id: id, lead_id: marina.lead, corretor_user_id: null, status: "pendente", motivo: null },
    ]);
    expect(await avisosDe(outro.contato)).toEqual([]);
    const { rows } = await pool.query(
      "select count(*)::int as n from event_log where event_type='imobiliario.aviso_de_imovel_novo' and organization_id=$1 and entity_id in (select id from imoveis_avisos where contact_id=$2)",
      [a, marina.contato],
    );
    expect(rows).toEqual([{ n: 1 }]);
  });

  it("lead aberto que conversou dentro do prazo, ou que já fechou negócio, não recebe", async () => {
    const recente = await cliente(a, { status: "open", ultimaMensagemHaDias: 3 });
    const ganho = await cliente(a, { status: "won" });
    const sumido = await cliente(a, { status: "open", ultimaMensagemHaDias: 45 });
    const { evento } = await imovelNovo(a);

    await casarImovelNovo(deps(), evento);

    expect(await avisosDe(recente.contato)).toEqual([]);
    expect(await avisosDe(ganho.contato)).toEqual([]);
    expect((await avisosDe(sumido.contato)).map((x) => x.status)).toEqual(["pendente"]);
  });

  it("o prazo do gestor decide quem é antigo", async () => {
    await ligar(a, true, 60);
    const sumido = await cliente(a, { status: "open", ultimaMensagemHaDias: 45 });
    const { evento } = await imovelNovo(a);

    await casarImovelNovo(deps(), evento);

    expect(await avisosDe(sumido.contato)).toEqual([]);
  });

  it("quem pediu para não receber nunca entra na fila", async () => {
    const bloqueado = await cliente(a, { bloqueado: true });
    const recusou = await cliente(a, { recusouMarketing: true });
    const { evento } = await imovelNovo(a);

    await casarImovelNovo(deps(), evento);

    expect(await avisosDe(bloqueado.contato)).toEqual([]);
    expect(await avisosDe(recusou.contato)).toEqual([]);
  });

  it("com a automação desligada, nada entra na fila", async () => {
    await ligar(a, false);
    const marina = await cliente(a);
    const { evento } = await imovelNovo(a);

    const r = await casarImovelNovo(deps(), evento);

    expect(r).toMatchObject({ status: "skipped", detail: "automacao_desligada" });
    expect(await avisosDe(marina.contato)).toEqual([]);
  });

  it("dois imóveis compatíveis para o mesmo lead: um aviso; o segundo fica pulado por aviso recente", async () => {
    const marina = await cliente(a);
    const primeiro = await imovelNovo(a);
    const segundo = await imovelNovo(a, { preco_cents: 39_000_000 });

    await casarImovelNovo(deps(), primeiro.evento);
    await casarImovelNovo(deps(), segundo.evento);
    await casarImovelNovo(deps(), segundo.evento);

    expect((await avisosDe(marina.contato)).map((x) => [x.product_id, x.status, x.motivo])).toEqual([
      [primeiro.id, "pendente", null],
      [segundo.id, "pulado", "aviso_recente"],
    ]);
  });

  it("o corretor dono do negócio fica anotado no aviso (é ele que será avisado da resposta)", async () => {
    const marina = await cliente(a, { dono: corretorA });
    const { evento } = await imovelNovo(a);

    await casarImovelNovo(deps(), evento);

    expect((await avisosDe(marina.contato)).map((x) => x.corretor_user_id)).toEqual([corretorA]);
  });

  it("imóvel importado por planilha (M04) também dispara", async () => {
    const marina = await cliente(a);
    const r = await importarPlanilhaDeImoveis(db, {
      orgId: a,
      userId: gestorA,
      nomeDoArquivo: "novos.csv",
      bytes: new TextEncoder().encode(
        ["Código;Título;Finalidade;Tipo;Cidade;Bairro;Preço;Quartos", "PLAN-01;Casa nova;Venda;Casa;Gravataí;Centro;385.000,00;3"].join("\r\n"),
      ).buffer as ArrayBuffer,
    });
    if (!r.ok) throw new Error(r.mensagem);
    const { rows } = await pool.query("select id from catalog_products where organization_id=$1 and codigo='PLAN-01'", [a]);

    await casarImovelNovo(deps(), await eventoDoImovel(rows[0].id));

    expect((await avisosDe(marina.contato)).map((x) => [x.product_id, x.status])).toEqual([[rows[0].id, "pendente"]]);
  });

  it("uma imobiliária não alcança a busca da outra", async () => {
    const deB = await cliente(b);
    const { evento } = await imovelNovo(a);

    await casarImovelNovo(deps(), evento);

    expect(await avisosDe(deB.contato)).toEqual([]);
  });
});

describe("enviarAvisoDeImovelNovo", () => {
  // Terça-feira, 22/12/2026, 12h em São Paulo: dentro da janela de segunda a sábado, 9h às 20h.
  const TERCA = new Date("2026-12-22T15:00:00Z");
  let enviadas: Array<{ canal: string; contato: string; texto: string; chave: string }> = [];
  let vetoDoCanal: Date | null = null;
  let provedorRecusa = false;

  function depsDoEnvio(agora = TERCA): DepsDoEnvio {
    return {
      supabase: db,
      clock: () => agora,
      ritmoDoCanal: async () => (vetoDoCanal ? { pode: false, tentarEm: vetoDoCanal } : { pode: true }),
      enviar: async (pedido) => {
        if (provedorRecusa) return { ok: false, motivo: "provedor_recusou" };
        enviadas.push({ canal: pedido.channelSessionId, contato: pedido.contactId, texto: pedido.texto, chave: pedido.chave });
        const { rows } = await pool.query("select id from conversations where contact_id=$1", [pedido.contactId]);
        return { ok: true, conversationId: rows[0].id };
      },
    };
  }

  /** Um aviso já na fila, como `fn_imobiliario_enfileirar_aviso` deixa. */
  async function avisoNaFila(extra: { dono?: string; bloqueado?: boolean } = {}) {
    const marina = await cliente(a, { dono: extra.dono, bloqueado: extra.bloqueado });
    const imovel = await imovelNovo(a);
    const id = randomUUID();
    await pool.query(
      "insert into imoveis_avisos(id,organization_id,product_id,contact_id,lead_id,corretor_user_id) values($1,$2,$3,$4,$5,$6)",
      [id, a, imovel.id, marina.contato, marina.lead, extra.dono ?? null],
    );
    const evento: EventRow = {
      id: randomUUID(),
      organization_id: a,
      event_type: "imobiliario.aviso_de_imovel_novo",
      entity_kind: "imoveis_aviso",
      entity_id: id,
      payload: { organization_id: a },
      metadata: {},
      consumed_by: [],
      attempts: 0,
    };
    return { id, evento, marina, imovel };
  }

  async function estado(id: string) {
    const { rows } = await pool.query("select status, motivo, channel_session_id, enviado_em from imoveis_avisos where id=$1", [id]);
    return rows[0];
  }

  beforeEach(() => {
    enviadas = [];
    vetoDoCanal = null;
    provedorRecusa = false;
  });

  it("manda pelo número em que o cliente falou, com o texto do aviso, e marca enviado", async () => {
    const { id, evento, marina } = await avisoNaFila();

    const r = await enviarAvisoDeImovelNovo(depsDoEnvio(), evento);

    expect({ status: r.status, detail: r.detail }).toEqual({ status: "ok", detail: undefined });
    expect(enviadas).toEqual([
      {
        canal: canalA,
        contato: marina.contato,
        chave: `imovel-novo:${id}`,
        texto: [
          "Oi, Marina! Entrou um imóvel que combina com o que você procurava:",
          "",
          "Casa · 3 quartos · Centro, Gravataí · R$ 380.000,00",
          "",
          "Quer ver as fotos?",
          "",
          'Se não quiser mais receber estes avisos, responda "SAIR".',
        ].join("\n"),
      },
    ]);
    expect(await estado(id)).toEqual({ status: "enviado", motivo: null, channel_session_id: canalA, enviado_em: TERCA });
  });

  it("deixa a marca no histórico do negócio e na auditoria", async () => {
    const { id, evento, marina } = await avisoNaFila();

    await enviarAvisoDeImovelNovo(depsDoEnvio(), evento);

    const historico = await pool.query("select type from crm_lead_activities where lead_id=$1", [marina.lead]);
    expect(historico.rows.map((x) => x.type)).toContain("imovel_novo_avisado");
    const auditoria = await pool.query("select action from api_audit_log where resource_id=$1", [id]);
    expect(auditoria.rows).toEqual([{ action: "imobiliario.aviso_enviado" }]);
  });

  it("no domingo não manda: espera a segunda às 9h", async () => {
    const { id, evento } = await avisoNaFila();

    const r = await enviarAvisoDeImovelNovo(depsDoEnvio(new Date("2026-12-27T15:00:00Z")), evento);

    expect(r).toMatchObject({ status: "retry", retry_at: "2026-12-28T12:00:00.000Z" });
    expect(enviadas).toEqual([]);
    expect((await estado(id)).status).toBe("pendente");
  });

  it("com 30 avisos saídos do número na última hora, o 31º espera o mais antigo sair da conta", async () => {
    const { evento, imovel } = await avisoNaFila();
    await pool.query(
      `with novos as (
         insert into contacts(id,organization_id,display_name,phone_number)
         select gen_random_uuid(), $1, 'Teto ' || g, '+5551870' || lpad(g::text, 5, '0') from generate_series(1, 30) g
         returning id)
       insert into imoveis_avisos(organization_id,product_id,contact_id,status,channel_session_id,enviado_em)
       select $1, $2, id, 'enviado', $3, $4::timestamptz - interval '40 minutes' from novos`,
      [a, imovel.id, canalA, TERCA.toISOString()],
    );

    const r = await enviarAvisoDeImovelNovo(depsDoEnvio(), evento);

    expect(r).toMatchObject({ status: "retry", retry_at: "2026-12-22T15:20:00.000Z" });
    expect(enviadas).toEqual([]);
    await pool.query("delete from imoveis_avisos where organization_id=$1 and status='enviado'", [a]);
    await pool.query("delete from contacts where organization_id=$1 and display_name like 'Teto %'", [a]);
  });

  it("quem pediu para parar depois de entrar na fila não recebe: o aviso fica pulado", async () => {
    const { id, evento, marina } = await avisoNaFila();
    await pool.query("update contacts set is_blocked=true where id=$1", [marina.contato]);

    const r = await enviarAvisoDeImovelNovo(depsDoEnvio(), evento);

    expect(r).toMatchObject({ status: "skipped" });
    expect(enviadas).toEqual([]);
    expect(await estado(id)).toMatchObject({ status: "pulado", motivo: "opt_out" });
  });

  it("cliente anonimizado (LGPD) depois de entrar na fila não recebe: o aviso fica pulado", async () => {
    const { id, evento, marina } = await avisoNaFila();
    // O caminho real da anonimização (o mesmo que o pedido de LGPD executa).
    await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [a, marina.contato]);

    await enviarAvisoDeImovelNovo(depsDoEnvio(), evento);

    expect(enviadas).toEqual([]);
    expect(await estado(id)).toMatchObject({ status: "pulado", motivo: "anonimizado" });
  });

  it("automação desligada ou imóvel que saiu de disponível: não manda", async () => {
    const desligada = await avisoNaFila();
    const reservado = await avisoNaFila();
    await pool.query("update imoveis_detalhes set status='reservado' where product_id=$1", [reservado.imovel.id]);

    await enviarAvisoDeImovelNovo(depsDoEnvio(), reservado.evento);
    await ligar(a, false);
    await enviarAvisoDeImovelNovo(depsDoEnvio(), desligada.evento);

    expect(enviadas).toEqual([]);
    expect(await estado(reservado.id)).toMatchObject({ status: "pulado", motivo: "imovel_indisponivel" });
    expect(await estado(desligada.id)).toMatchObject({ status: "pulado", motivo: "automacao_desligada" });
  });

  it("a proteção do número manda esperar: tenta de novo na hora que ela diz, sem marcar enviado", async () => {
    const { id, evento } = await avisoNaFila();
    vetoDoCanal = new Date("2026-12-22T15:07:00Z");

    const r = await enviarAvisoDeImovelNovo(depsDoEnvio(), evento);

    expect(r).toMatchObject({ status: "retry", retry_at: "2026-12-22T15:07:00.000Z" });
    expect((await estado(id)).status).toBe("pendente");
  });

  it("nunca manda duas vezes, e o provedor que recusa deixa o aviso como falhou, sem reenviar", async () => {
    const certo = await avisoNaFila();
    await enviarAvisoDeImovelNovo(depsDoEnvio(), certo.evento);
    const segunda = await enviarAvisoDeImovelNovo(depsDoEnvio(), certo.evento);

    const recusado = await avisoNaFila();
    provedorRecusa = true;
    await enviarAvisoDeImovelNovo(depsDoEnvio(), recusado.evento);
    provedorRecusa = false;
    await enviarAvisoDeImovelNovo(depsDoEnvio(), recusado.evento);

    expect(segunda.status).toBe("skipped");
    expect(enviadas.map((e) => e.chave)).toEqual([`imovel-novo:${certo.id}`]);
    expect(await estado(recusado.id)).toMatchObject({ status: "falhou", motivo: "provedor_recusou" });
  });

  it("lead com corretor dono: depois do envio a conversa é dele, e a Lia fica calada", async () => {
    const { evento, marina } = await avisoNaFila({ dono: corretorA });

    await enviarAvisoDeImovelNovo(depsDoEnvio(), evento);

    const { rows } = await pool.query(
      "select assigned_to_user_id, bot_silenced_until = 'infinity'::timestamptz as calada from conversations where contact_id=$1",
      [marina.contato],
    );
    expect(rows).toEqual([{ assigned_to_user_id: corretorA, calada: true }]);
  });
});

describe("imoveis_avisos pela sessão (RLS)", () => {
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

  it("o corretor lê os avisos da própria imobiliária e nenhum da outra", async () => {
    await ligar(a, true);
    await ligar(b, true);
    for (const org of [a, b]) {
      await cliente(org, { status: "lost" });
      const imovel = await imovelNovo(org);
      await casarImovelNovo(deps(), await eventoDoImovel(imovel.id));
    }

    const orgs = await comoUsuario<{ organization_id: string }>(corretorA, "select distinct organization_id from imoveis_avisos");

    expect(orgs.map((o) => o.organization_id)).toEqual([a]);
  });

  it("ninguém grava nem muda aviso pela sessão: quem grava é o servidor", async () => {
    const imovel = await imovelNovo(a);
    await expect(
      comoUsuario(
        gestorA,
        "insert into imoveis_avisos(organization_id,product_id,contact_id) values($1,$2,gen_random_uuid())",
        [a, imovel.id],
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      comoUsuario(gestorA, "update imoveis_avisos set status='enviado' where organization_id=$1", [a]),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("registrarRespostaAoAviso", () => {
  const ENVIADO_EM = new Date("2026-12-22T15:00:00Z");
  const RESPOSTA_EM = new Date("2026-12-22T15:30:00Z");
  let paraCorretor: Array<{ canal: string; para: string; corpo: string }> = [];
  const transporte: TransporteDoAviso = {
    configurado: async () => true,
    resolveDestino: async (_org, _canal, telefone) => telefone,
    envia: async (_org, canal, para, corpo) => {
      paraCorretor.push({ canal: canal.id, para, corpo });
      return { externalId: `msg-${paraCorretor.length}` };
    },
  };

  function depsDaResposta(agora = RESPOSTA_EM) {
    return { supabase: db, clock: () => agora, carregaCanal: createSupabaseAvisoDb(db).carregaCanal, transporte };
  }

  /** Um aviso que já saiu, e a mensagem do cliente chegando depois dele. */
  async function avisoEnviado(extra: { dono?: string; enviadoEm?: Date } = {}) {
    const marina = await cliente(a, { dono: extra.dono });
    const imovel = await imovelNovo(a);
    const id = randomUUID();
    await pool.query(
      `insert into imoveis_avisos(id,organization_id,product_id,contact_id,lead_id,corretor_user_id,status,channel_session_id,enviado_em)
       values($1,$2,$3,$4,$5,$6,'enviado',$7,$8)`,
      [id, a, imovel.id, marina.contato, marina.lead, extra.dono ?? null, canalA, (extra.enviadoEm ?? ENVIADO_EM).toISOString()],
    );
    const mensagem: EventRow = {
      id: randomUUID(),
      organization_id: a,
      event_type: "message.received",
      entity_kind: "message",
      entity_id: randomUUID(),
      payload: { contact_id: marina.contato },
      metadata: {},
      consumed_by: [],
      attempts: 0,
    };
    return { id, mensagem, marina, imovel };
  }

  async function respondidoEm(id: string) {
    const { rows } = await pool.query("select respondido_em from imoveis_avisos where id=$1", [id]);
    return rows[0].respondido_em;
  }

  beforeEach(async () => {
    paraCorretor = [];
    await pool.query("update user_organizations set whatsapp_e164='+5551900000009' where user_id=$1", [corretorA]);
  });

  it("lead com corretor dono: o corretor recebe no WhatsApp quem respondeu, o imóvel e o link", async () => {
    const { id, mensagem, marina, imovel } = await avisoEnviado({ dono: corretorA });
    const { rows } = await pool.query("select phone_number from contacts where id=$1", [marina.contato]);

    const r = await registrarRespostaAoAviso(depsDaResposta(), mensagem);

    expect(r).toMatchObject({ status: "ok", detail: "corretor_avisado" });
    expect(paraCorretor).toEqual([
      {
        canal: canalA,
        para: "+5551900000009",
        corpo: respostaAoCorretor({
          nome: "Marina Souza",
          telefone: rows[0].phone_number,
          imovel: {
            id: imovel.id, codigo: `N-${imovel.id.slice(0, 6)}`, nome: "Casa com pátio", descricao: null,
            preco_cents: 38_000_000, moeda: "BRL", fotos: [], finalidade: "venda", tipo: "casa", cidade: "Gravataí",
            bairro: "Centro", condominio_cents: null, quartos: 3, suites: null, vagas: null, area_m2: null, link: null,
            status: "disponivel", updated_at: "", campos: {},
          },
        }),
      },
    ]);
    expect(await respondidoEm(id)).toEqual(RESPOSTA_EM);
  });

  it("lead sem corretor: ninguém é avisado, e a conversa segue sem dono e sem silêncio — a Lia atende", async () => {
    const { id, mensagem, marina } = await avisoEnviado();

    const r = await registrarRespostaAoAviso(depsDaResposta(), mensagem);

    expect(r).toMatchObject({ status: "ok", detail: "lia_atende" });
    expect(paraCorretor).toEqual([]);
    expect(await respondidoEm(id)).toEqual(RESPOSTA_EM);
    const { rows } = await pool.query("select assigned_to_user_id, bot_silenced_until from conversations where contact_id=$1", [marina.contato]);
    expect(rows).toEqual([{ assigned_to_user_id: null, bot_silenced_until: null }]);
  });

  it("sem corretor, mas o cliente já foi passado a um humano: a Lia não pode responder, e o gestor é avisado na Central", async () => {
    const { id, mensagem, marina } = await avisoEnviado();
    await pool.query("update contacts set force_human=true where id=$1", [marina.contato]);

    const r = await registrarRespostaAoAviso(depsDaResposta(), mensagem);

    expect(r).toMatchObject({ status: "ok", detail: "gestor_avisado" });
    const { rows } = await pool.query(
      "select kind, status, title from agent_inbox_items where organization_id=$1 and ref_kind='imoveis_aviso' and ref_id=$2",
      [a, id],
    );
    expect(rows).toEqual([{ kind: "other", status: "open", title: "Marina Souza respondeu ao aviso de imóvel novo e está sem corretor" }]);
  });

  it("a mesma resposta não avisa duas vezes, e mensagem 7 dias depois do aviso não é resposta a ele", async () => {
    const respondido = await avisoEnviado({ dono: corretorA });
    await registrarRespostaAoAviso(depsDaResposta(), respondido.mensagem);
    const outraMensagem = await registrarRespostaAoAviso(depsDaResposta(), respondido.mensagem);

    const antigo = await avisoEnviado({ dono: corretorA, enviadoEm: new Date("2026-12-10T15:00:00Z") });
    const tarde = await registrarRespostaAoAviso(depsDaResposta(), antigo.mensagem);

    expect(outraMensagem).toMatchObject({ status: "skipped" });
    expect(tarde).toMatchObject({ status: "skipped" });
    expect(paraCorretor).toHaveLength(1);
    expect(await respondidoEm(antigo.id)).toBeNull();
  });
});

describe("migration 9728", () => {
  it("está espelhada no baseline, inteira (é a definição final da provisionadora do módulo)", () => {
    const nome = readdirSync("supabase/migrations").find((f) => f.endsWith("_9728_imoveis_aviso_de_imovel_novo.sql"));
    const m08 = readFileSync(`supabase/migrations/${nome}`, "utf8");
    const baseline = readFileSync("supabase/baseline.sql", "utf8");

    expect(baseline).toContain(m08.split("\n").slice(1).join("\n").trimEnd());
    // Uma definição só da provisionadora no baseline: a desta migration.
    expect(baseline.split("create or replace function public.fn_imobiliario_provisionar(").length - 1).toBe(1);
  });
});
