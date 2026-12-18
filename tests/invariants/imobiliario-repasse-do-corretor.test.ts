/**
 * O REPASSE SEM O "OK" — o consumidor de `imobiliario.prazo_do_ok` contra o
 * banco real (ticket M07 de docs/imobiliario/tickets.md).
 *
 * Roda com o `SupabaseClient` feito de `pg` de verdade e o relógio injetado.
 * Nada é falso: a escolha do próximo corretor usa os elegíveis do número
 * (`loadEligibleAttendants`) e a troca de dono, `fn_conversation_assign`.
 *
 * O que se mede: vencido o prazo sem o "ok", a conversa vai ao próximo corretor
 * do rodízio (pulando quem já recebeu), um resumo novo é pedido para ele e o
 * gestor é avisado na Central com o nome do cliente; antes do prazo, espera;
 * com a regra desligada ou já confirmado, não repassa; quando todos já
 * receberam, a conversa fica sem dono e o gestor é avisado, sem laço; mudar o
 * prazo vale na hora.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { EventRow } from "@/lib/event-log/dispatcher";
import { conferirPrazoDoOk } from "@/lib/imoveis/repasse-do-corretor";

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
const [ana, bia, caio] = [randomUUID(), randomUUID(), randomUUID()];
const canal = randomUUID();
const contato = randomUUID();
const conversa = randomUUID();
const lead = randomUUID();
// Quarta-feira, 16/12/2026, 14h em São Paulo: horário comercial.
const ENVIO = new Date("2026-12-16T17:00:00Z");
const minutosDepois = (m: number) => new Date(ENVIO.getTime() + m * 60_000);

/** O encaminhamento cujo resumo saiu para `corretor` no ENVIO e espera o "ok". */
async function resumoEnviado(corretor: string, extra: { confirmado?: boolean } = {}): Promise<{ id: string; evento: EventRow }> {
  const id = randomUUID();
  await pool.query(
    `insert into imoveis_encaminhamentos(id,organization_id,contact_id,lead_id,conversation_id,tipo,dados,enviar_em,
       corretor_user_id,canal_session_id,resumo_enviado_em,confirmado_em)
     values($1,$2,$3,$4,$5,'compra',$6,$7,$8,$9,$7,$10)`,
    [id, a, contato, lead, conversa, { nome: "Maria Souza" }, ENVIO.toISOString(), corretor, canal, extra.confirmado ? ENVIO.toISOString() : null],
  );
  const evento: EventRow = {
    id: randomUUID(),
    organization_id: a,
    event_type: "imobiliario.prazo_do_ok",
    entity_kind: "imoveis_encaminhamento",
    entity_id: id,
    payload: { organization_id: a },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
  return { id, evento };
}

async function regra(ligada: boolean, prazo = 15) {
  await pool.query(
    `insert into imobiliario_configuracoes(organization_id,repasse_ligado,prazo_do_ok_minutos) values($1,$2,$3)
     on conflict (organization_id) do update set repasse_ligado=$2, prazo_do_ok_minutos=$3`,
    [a, ligada, prazo],
  );
}

const conferir = (evento: EventRow, agora: Date) => conferirPrazoDoOk({ supabase: db, clock: () => agora }, evento);

async function donoDaConversa(): Promise<string | null> {
  const { rows } = await pool.query("select assigned_to_user_id from conversations where id=$1", [conversa]);
  return rows[0].assigned_to_user_id;
}

async function avisos(): Promise<Array<{ title: string; body: string }>> {
  const { rows } = await pool.query(
    "select title, body from agent_inbox_items where organization_id=$1 and ref_kind='imobiliario_encaminhamento' order by created_at",
    [a],
  );
  return rows;
}

beforeAll(async () => {
  await pool.query("select public.fn_imobiliario_provisionar()");
  await pool.query("insert into modulos_instalados(modulo,estado) values('imobiliario','ativo') on conflict (modulo) do update set estado='ativo'");
  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name,timezone) values($1,'repasse-a','Imob QA','Imob QA','America/Sao_Paulo')",
    [a],
  );
  for (const [id, nome, whatsapp] of [[ana, "ana", "+5551991110001"], [bia, "bia", "+5551991110002"], [caio, "caio", "+5551991110003"]] as const) {
    await pool.query("insert into auth.users(id,email) values($1,$2)", [id, `${nome}@repasse.invariant.test`]);
    await pool.query(
      "insert into user_organizations(user_id,organization_id,role,accepted_at,whatsapp_e164) values($1,$2,'agent',now(),$3)",
      [id, a, whatsapp],
    );
    await pool.query(
      "insert into attendant_availability(organization_id,user_id,is_available,online_any_time,capacity_unlimited) values($1,$2,true,true,true)",
      [a, id],
    );
  }
  await pool.query(
    "insert into channel_sessions(id,organization_id,waha_session_name,status,webhook_secret_encrypted) values($1,$2,'repasse-a','WORKING',decode('00','hex'))",
    [canal, a],
  );
  await pool.query("insert into contacts(id,organization_id,display_name,phone_number) values($1,$2,'Maria Souza','+5551999998888')", [contato, a]);
  await pool.query("insert into conversations(id,organization_id,contact_id,channel_session_id,status) values($1,$2,$3,$4,'open')", [conversa, a, contato, canal]);
  const funil = randomUUID();
  const etapa = randomUUID();
  await pool.query("insert into crm_pipelines(id,organization_id,name,slug) values($1,$2,'Imobiliário','imobiliario')", [funil, a]);
  await pool.query("insert into crm_stages(id,organization_id,pipeline_id,name,slug,position) values($1,$2,$3,'Novo','novo',1)", [etapa, a, funil]);
  await pool.query("insert into crm_leads(id,organization_id,pipeline_id,stage_id,contact_id,title) values($1,$2,$3,$4,$5,'Maria')", [lead, a, funil, etapa, contato]);
});

beforeEach(async () => {
  await pool.query("delete from imoveis_encaminhamentos where organization_id=$1", [a]);
  await pool.query("delete from agent_inbox_items where organization_id=$1", [a]);
  await pool.query("delete from event_log where organization_id=$1 and event_type='imobiliario.resumo_ao_corretor'", [a]);
  await pool.query("update conversations set assigned_to_user_id=$2, assignee_kind='user' where id=$1", [conversa, ana]);
  await regra(true);
});

afterAll(async () => {
  await pool.end();
});

describe("o repasse sem o 'ok'", () => {
  it("vencido o prazo, a conversa vai ao próximo do rodízio e um resumo novo é pedido para ele", async () => {
    const { evento } = await resumoEnviado(ana);

    const r = await conferir(evento, minutosDepois(16));

    expect(r.status).toBe("ok");
    const proximo = [bia, caio].sort()[0];
    expect(await donoDaConversa()).toBe(proximo);
    const novos = await pool.query(
      "select id from imoveis_encaminhamentos where conversation_id=$1 and resumo_enviado_em is null",
      [conversa],
    );
    expect(novos.rows).toHaveLength(1);
    const pedido = await pool.query(
      "select count(*)::int as n from event_log where event_type='imobiliario.resumo_ao_corretor' and entity_id=$1",
      [novos.rows[0].id],
    );
    expect(pedido.rows).toEqual([{ n: 1 }]);
  });

  it("corretor sem WhatsApp no perfil não entra no repasse: sem ele o resumo não sai e o prazo nunca correria", async () => {
    // Os dois que poderiam receber ficam sem WhatsApp: ninguém sobra, a conversa
    // fica sem dono e o gestor é avisado — em vez de ir parar com quem nem sabe.
    await pool.query("update user_organizations set whatsapp_e164=null where user_id = any($1) and organization_id=$2", [[bia, caio], a]);
    try {
      const { evento } = await resumoEnviado(ana);

      await conferir(evento, minutosDepois(16));

      expect(await donoDaConversa()).toBeNull();
      expect((await avisos())[0]?.title).toContain("Ninguém confirmou");
    } finally {
      await pool.query("update user_organizations set whatsapp_e164='+5551991110002' where user_id=$1 and organization_id=$2", [bia, a]);
      await pool.query("update user_organizations set whatsapp_e164='+5551991110003' where user_id=$1 and organization_id=$2", [caio, a]);
    }
  });

  it("o gestor é avisado na Central com o nome do cliente", async () => {
    const { evento } = await resumoEnviado(ana);

    await conferir(evento, minutosDepois(16));

    const lista = await avisos();
    expect(lista).toHaveLength(1);
    expect(lista[0]?.title).toContain("Maria Souza");
  });

  it("aparece no histórico do negócio e na auditoria", async () => {
    const { id, evento } = await resumoEnviado(ana);

    await conferir(evento, minutosDepois(16));

    const atividade = await pool.query(
      "select count(*)::int as n from crm_lead_activities where lead_id=$1 and type='corretor_nao_confirmou' and source_id=$2",
      [lead, id],
    );
    expect(atividade.rows).toEqual([{ n: 1 }]);
    const auditoria = await pool.query(
      "select count(*)::int as n from api_audit_log where organization_id=$1 and action='imobiliario.lead_repassado' and resource_id=$2",
      [a, id],
    );
    expect(auditoria.rows).toEqual([{ n: 1 }]);
  });

  it("antes do prazo, espera até o vencimento e não mexe em nada", async () => {
    const { evento } = await resumoEnviado(ana);

    const r = await conferir(evento, minutosDepois(10));

    expect(r).toMatchObject({ status: "retry", retry_at: minutosDepois(15).toISOString() });
    expect(await donoDaConversa()).toBe(ana);
  });

  it("com a regra desligada, não há repasse", async () => {
    await regra(false);
    const { evento } = await resumoEnviado(ana);

    const r = await conferir(evento, minutosDepois(60));

    expect(r).toMatchObject({ status: "skipped", detail: "regra_desligada" });
    expect(await donoDaConversa()).toBe(ana);
    expect(await avisos()).toEqual([]);
  });

  it("já confirmado, não há repasse", async () => {
    const { evento } = await resumoEnviado(ana, { confirmado: true });

    const r = await conferir(evento, minutosDepois(60));

    expect(r).toMatchObject({ status: "skipped", detail: "ja_confirmado" });
    expect(await donoDaConversa()).toBe(ana);
  });

  it("quando todos já receberam, a conversa fica sem dono e o gestor é avisado — sem laço", async () => {
    await resumoEnviado(bia);
    await resumoEnviado(caio);
    const { evento } = await resumoEnviado(ana);

    const r = await conferir(evento, minutosDepois(16));

    expect(r.status).toBe("ok");
    expect(await donoDaConversa()).toBeNull();
    const novos = await pool.query("select count(*)::int as n from imoveis_encaminhamentos where conversation_id=$1 and resumo_enviado_em is null", [conversa]);
    expect(novos.rows).toEqual([{ n: 0 }]);
    const lista = await avisos();
    expect(lista).toHaveLength(1);
    expect(lista[0]?.title).toContain("Maria Souza");
  });

  it("mudar o prazo nas configurações vale na hora, sem reiniciar nada", async () => {
    await regra(true, 30);
    const { evento } = await resumoEnviado(ana);
    const antes = await conferir(evento, minutosDepois(20));
    expect(antes.status).toBe("retry");

    await regra(true, 15);
    const depois = await conferir(evento, minutosDepois(20));

    expect(depois.status).toBe("ok");
    expect(await donoDaConversa()).not.toBe(ana);
  });
});
