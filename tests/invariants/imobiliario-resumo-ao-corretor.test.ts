/**
 * O RESUMO AO CORRETOR — o consumidor de `imobiliario.resumo_ao_corretor`
 * contra o banco real (ticket M06 de docs/imobiliario/tickets.md).
 *
 * Roda com o `SupabaseClient` feito de `pg` de verdade. A única peça falsa é o
 * TRANSPORTE do WhatsApp (a fronteira com o provedor): ele só anota para quem,
 * por qual número e o que sairia. O canal é lido pelo leitor de produção do
 * aviso (`createSupabaseAvisoDb`).
 *
 * O que se mede: espera o horário comercial e o corretor; manda ao WhatsApp do
 * corretor, pelo número da conversa ou pelo segundo número configurado; o texto
 * é o resumo com a busca e os imóveis; uma vez enviado, não manda de novo.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { createSupabaseAvisoDb, type TransporteDoAviso } from "@/lib/escalacao/aviso-ao-suporte";
import { enviarResumoAoCorretor } from "@/lib/imoveis/resumo-ao-corretor";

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
const corretor = randomUUID();
const semWhatsapp = randomUUID();
const canalClientes = randomUUID();
const canalAvisos = randomUUID();
const contato = randomUUID();
const conversa = randomUUID();
const lead = randomUUID();
// Quarta-feira, 16/12/2026, 14h em São Paulo: dentro do horário comercial.
const AGORA = new Date("2026-12-16T17:00:00Z");

let enviados: Array<{ canal: string; para: string; corpo: string }> = [];
const transporte: TransporteDoAviso = {
  configurado: async () => true,
  resolveDestino: async (_org, _canal, telefone) => telefone,
  envia: async (_org, canal, para, corpo) => {
    enviados.push({ canal: canal.id, para, corpo });
    return { externalId: `msg-${enviados.length}` };
  },
};

function deps() {
  return {
    supabase: db,
    carregaCanal: createSupabaseAvisoDb(db).carregaCanal,
    transporte,
    clock: () => AGORA,
  };
}

async function encaminhamento(extra: { enviar_em?: Date; corretor?: string | null } = {}) {
  const id = randomUUID();
  await pool.query(
    `insert into imoveis_encaminhamentos(id,organization_id,contact_id,lead_id,conversation_id,tipo,dados,enviar_em)
     values($1,$2,$3,$4,$5,'compra',$6,$7)`,
    [id, a, contato, lead, conversa, { nome: "Maria Souza", prazo: "até 3 meses", visita: "sábado de manhã" }, (extra.enviar_em ?? AGORA).toISOString()],
  );
  await pool.query("update conversations set assigned_to_user_id=$2 where id=$1", [conversa, extra.corretor === undefined ? corretor : extra.corretor]);
  const evento: EventRow = {
    id: randomUUID(),
    organization_id: a,
    event_type: "imobiliario.resumo_ao_corretor",
    entity_kind: "imoveis_encaminhamento",
    entity_id: id,
    payload: { organization_id: a },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
  return { id, evento };
}

const RESUMO = [
  "Novo cliente encaminhado",
  "Tipo: Compra",
  "Nome: Maria Souza",
  "Busca: Casa · Gravataí · até R$ 400.000,00",
  "Imóveis de interesse:",
  "• A-PISCINA — Casa · 3 quartos · Parque dos Anjos, Gravataí · R$ 390.000,00",
  "Prazo: até 3 meses",
  "Visita: sábado de manhã",
  "Conversar: https://wa.me/5551999998888",
].join("\n");

beforeAll(async () => {
  await pool.query("select public.fn_imobiliario_provisionar()");
  await pool.query("insert into modulos_instalados(modulo,estado) values('imobiliario','ativo') on conflict (modulo) do update set estado='ativo'");
  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name,timezone) values($1,'resumo-a','Imob QA','Imob QA','America/Sao_Paulo')",
    [a],
  );
  for (const [id, email, whatsapp] of [[corretor, "corretor@resumo.invariant.test", "+5551900000001"], [semWhatsapp, "sem@resumo.invariant.test", null]] as const) {
    await pool.query("insert into auth.users(id,email) values($1,$2)", [id, email]);
    await pool.query("insert into user_organizations(user_id,organization_id,role,accepted_at,whatsapp_e164) values($1,$2,'agent',now(),$3)", [id, a, whatsapp]);
  }
  for (const [canal, nome] of [[canalClientes, "clientes"], [canalAvisos, "avisos"]] as const) {
    await pool.query(
      "insert into channel_sessions(id,organization_id,waha_session_name,status,webhook_secret_encrypted) values($1,$2,$3,'WORKING',decode('00','hex'))",
      [canal, a, `resumo-${nome}`],
    );
  }
  await pool.query("insert into contacts(id,organization_id,display_name,phone_number) values($1,$2,'Maria Souza','+5551999998888')", [contato, a]);
  await pool.query("insert into conversations(id,organization_id,contact_id,channel_session_id,status) values($1,$2,$3,$4,'pending')", [conversa, a, contato, canalClientes]);
  const funil = randomUUID();
  const etapa = randomUUID();
  await pool.query("insert into crm_pipelines(id,organization_id,name,slug) values($1,$2,'Imobiliário','imobiliario')", [funil, a]);
  await pool.query("insert into crm_stages(id,organization_id,pipeline_id,name,slug,position) values($1,$2,$3,'Novo','novo',1)", [etapa, a, funil]);
  await pool.query("insert into crm_leads(id,organization_id,pipeline_id,stage_id,contact_id,title) values($1,$2,$3,$4,$5,'Maria')", [lead, a, funil, etapa, contato]);

  const imovel = randomUUID();
  await pool.query(
    "insert into catalog_products(id,organization_id,codigo,nome,preco_cents,controla_estoque,ativo,fotos) values($1,$2,'A-PISCINA','Casa com piscina',39000000,false,true,'{}')",
    [imovel, a],
  );
  await pool.query(
    "insert into imoveis_detalhes(product_id,organization_id,finalidade,tipo,cidade,bairro,quartos,status,link) values($1,$2,'venda','casa','Gravataí','Parque dos Anjos',3,'disponivel','https://exemplo.test/a-piscina')",
    [imovel, a],
  );
  await pool.query(
    "insert into imoveis_buscas(organization_id,contact_id,lead_id,criterios,codigos_oferecidos) values($1,$2,$3,$4,'{A-PISCINA}')",
    [a, contato, lead, { tipo: "casa", cidade: "Gravataí", preco_max_cents: 40000000 }],
  );
});

beforeEach(async () => {
  enviados = [];
  await pool.query("delete from imoveis_encaminhamentos where organization_id=$1", [a]);
  await pool.query("delete from imobiliario_configuracoes where organization_id=$1", [a]);
});

afterAll(async () => {
  await pool.end();
});

describe("o resumo ao corretor", () => {
  it("manda ao WhatsApp do corretor, pelo número da conversa, o resumo com a busca e os imóveis", async () => {
    const { evento } = await encaminhamento();

    const r = await enviarResumoAoCorretor(deps(), evento);

    expect(r.status).toBe("ok");
    expect(enviados).toEqual([{ canal: canalClientes, para: "+5551900000001", corpo: RESUMO }]);
  });

  it("registra no encaminhamento quem recebeu, por qual número e quando", async () => {
    const { id, evento } = await encaminhamento();

    await enviarResumoAoCorretor(deps(), evento);

    const { rows } = await pool.query("select corretor_user_id, canal_session_id, resumo_enviado_em from imoveis_encaminhamentos where id=$1", [id]);
    expect(rows).toEqual([{ corretor_user_id: corretor, canal_session_id: canalClientes, resumo_enviado_em: AGORA }]);
  });

  it("M07: depois do envio, agenda a conferência do 'ok' do corretor", async () => {
    const { id, evento } = await encaminhamento();

    await enviarResumoAoCorretor(deps(), evento);

    const { rows } = await pool.query(
      "select count(*)::int as n from event_log where organization_id=$1 and event_type='imobiliario.prazo_do_ok' and entity_id=$2",
      [a, id],
    );
    expect(rows).toEqual([{ n: 1 }]);
  });

  it("com o segundo número configurado pelo gestor, o resumo sai por ele", async () => {
    await pool.query("insert into imobiliario_configuracoes(organization_id,canal_do_resumo_id) values($1,$2)", [a, canalAvisos]);
    const { evento } = await encaminhamento();

    await enviarResumoAoCorretor(deps(), evento);

    expect(enviados.map((e) => e.canal)).toEqual([canalAvisos]);
  });

  it("antes do horário comercial, reagenda para a hora do envio e não manda nada", async () => {
    const oitoDaManha = new Date("2026-12-17T11:00:00Z");
    const { evento } = await encaminhamento({ enviar_em: oitoDaManha });

    const r = await enviarResumoAoCorretor(deps(), evento);

    expect(r).toMatchObject({ status: "retry", retry_at: oitoDaManha.toISOString() });
    expect(enviados).toEqual([]);
  });

  it("conversa ainda sem corretor (todos fora do horário): espera e tenta de novo em 5 minutos", async () => {
    const { evento } = await encaminhamento({ corretor: null });

    const r = await enviarResumoAoCorretor(deps(), evento);

    expect(r).toMatchObject({ status: "retry", retry_at: new Date(AGORA.getTime() + 5 * 60_000).toISOString() });
    expect(enviados).toEqual([]);
  });

  it("uma vez enviado, não manda de novo", async () => {
    const { evento } = await encaminhamento();

    await enviarResumoAoCorretor(deps(), evento);
    const segunda = await enviarResumoAoCorretor(deps(), evento);

    expect(segunda.status).toBe("skipped");
    expect(enviados).toHaveLength(1);
  });

  it("corretor sem WhatsApp no perfil: não manda e diz o motivo", async () => {
    const { evento } = await encaminhamento({ corretor: semWhatsapp });

    const r = await enviarResumoAoCorretor(deps(), evento);

    expect(r).toMatchObject({ status: "skipped", detail: "corretor_sem_whatsapp" });
    expect(enviados).toEqual([]);
  });
});
