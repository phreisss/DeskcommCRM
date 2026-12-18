/**
 * A LIA BUSCA IMÓVEIS — a ferramenta `crm_buscar_imoveis` contra o banco real
 * (ticket M05 de docs/imobiliario/tickets.md).
 *
 * O handler roda com o `SupabaseClient` de mentira feito de `pg` de verdade
 * (`tests/pg-como-supabase.ts`), como o turno do agente o chamaria: service
 * role, organização e contato do turno vindos do contexto, nunca do input.
 *
 * O que se mede aqui:
 *   - só volta imóvel disponível da PRÓPRIA imobiliária (vendido, reservado e o
 *     imóvel igualzinho da outra imobiliária nunca);
 *   - a busca (critérios) e os imóveis oferecidos ficam gravados no lead, em
 *     `imoveis_buscas`, para o M06 e o M08 lerem;
 *   - com o módulo suspenso, a ferramenta recusa e não grava nada;
 *   - pela sessão (RLS), uma imobiliária não lê a busca da outra, e o corretor
 *     não grava busca à mão.
 *
 * Banco novo por arquivo (`tests/db/banco-limpo-por-arquivo.ts`): instalar o
 * módulo aqui não vaza para os outros arquivos.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { crmBuscarImoveis } from "@/lib/mcp/tools/imoveis";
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
const corretorA = randomUUID();
const contatoA = randomUUID();
const contatoB = randomUUID();
const leadA = randomUUID();
const piscinaA = randomUUID();

function contexto(org: string, contato: string): McpContext {
  const agente = randomUUID();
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

async function imovel(org: string, codigo: string, detalhe: Record<string, unknown>, preco = 38_000_000) {
  const id = randomUUID();
  await pool.query(
    "insert into catalog_products(id,organization_id,codigo,nome,preco_cents,controla_estoque,ativo,fotos) values($1,$2,$3,$4,$5,false,$6,$7)",
    [id, org, codigo, `Imóvel ${codigo}`, preco, (detalhe.status ?? "disponivel") === "disponivel", [`${org}/${id}/capa.jpg`]],
  );
  await pool.query(
    "insert into imoveis_detalhes(product_id,organization_id,finalidade,tipo,cidade,bairro,quartos,status,link) values($1,$2,'venda','casa',$3,$4,$5,$6,$7)",
    [
      id,
      org,
      detalhe.cidade ?? "Gravataí",
      detalhe.bairro ?? "Centro",
      detalhe.quartos ?? 3,
      detalhe.status ?? "disponivel",
      detalhe.link ?? null,
    ],
  );
  return id;
}

const PEDIDO = { tipo: "casa", cidade: "Gravataí", preco_max_cents: 40_000_000, quartos_min: 3 } as const;

beforeAll(async () => {
  await pool.query("select public.fn_imobiliario_provisionar()");
  await pool.query("insert into modulos_instalados(modulo,estado) values('imobiliario','ativo') on conflict (modulo) do update set estado='ativo'");
  for (const [org, slug] of [[a, "busca-lia-a"], [b, "busca-lia-b"]] as const) {
    await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1,$2,'Imob QA','Imob QA')", [org, slug]);
  }
  await pool.query("insert into auth.users(id,email) values($1,'corretor@busca-lia.invariant.test')", [corretorA]);
  await pool.query("insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,'agent',now())", [corretorA, a]);
  await pool.query("insert into contacts(id,organization_id,display_name) values($1,$2,'Cliente A'),($3,$4,'Cliente B')", [contatoA, a, contatoB, b]);
  const funil = randomUUID();
  const etapa = randomUUID();
  await pool.query("insert into crm_pipelines(id,organization_id,name,slug) values($1,$2,'Imobiliário','imobiliario')", [funil, a]);
  await pool.query("insert into crm_stages(id,organization_id,pipeline_id,name,slug,position) values($1,$2,$3,'Novo','novo',1)", [etapa, a, funil]);
  await pool.query("insert into crm_leads(id,organization_id,pipeline_id,stage_id,contact_id,title) values($1,$2,$3,$4,$5,'Cliente A')", [leadA, a, funil, etapa, contatoA]);

  const comPiscina = await imovel(a, "A-PISCINA", { bairro: "Parque dos Anjos", link: "https://exemplo.test/a-piscina" }, 39_000_000);
  await imovel(a, "A-CENTRO", { bairro: "Centro" }, 35_000_000);
  await imovel(a, "A-VENDIDA", { status: "vendido" }, 30_000_000);
  await imovel(a, "A-RESERVADA", { status: "reservado" }, 31_000_000);
  await imovel(a, "A-CANOAS", { cidade: "Canoas" }, 30_000_000);
  await imovel(b, "B-IGUAL", {}, 30_000_000);
  await pool.query(
    "insert into imoveis_campos(id,organization_id,nome,tipo,usar_na_busca,posicao) values($1,$2,'Piscina','sim_nao',true,1)",
    [piscinaA, a],
  );
  await pool.query("insert into imoveis_valores(product_id,campo_id,organization_id,valor_bool) values($1,$2,$3,true)", [comPiscina, piscinaA, a]);
});

afterAll(async () => {
  await pool.end();
});

describe("crm_buscar_imoveis", () => {
  it("devolve só os disponíveis compatíveis da própria imobiliária, com legenda", async () => {
    const r = (await crmBuscarImoveis.handler(PEDIDO, contexto(a, contatoA))) as {
      imoveis: Array<{ codigo: string; legenda: string }>;
    };

    expect(r.imoveis.map((i) => i.codigo)).toEqual(["A-CENTRO", "A-PISCINA"]);
    expect(r.imoveis[1]!.legenda).toBe(
      "Casa · 3 quartos · Parque dos Anjos, Gravataí · R$ 390.000,00\nhttps://exemplo.test/a-piscina",
    );
  });

  it("'com piscina' filtra pelo campo personalizado da imobiliária", async () => {
    const r = (await crmBuscarImoveis.handler({ ...PEDIDO, campos: { piscina: true } }, contexto(a, contatoA))) as {
      imoveis: Array<{ codigo: string }>;
    };

    expect(r.imoveis.map((i) => i.codigo)).toEqual(["A-PISCINA"]);
  });

  it("a outra imobiliária, com o mesmo pedido, só vê o próprio imóvel", async () => {
    const r = (await crmBuscarImoveis.handler(PEDIDO, contexto(b, contatoB))) as { imoveis: Array<{ codigo: string }> };

    expect(r.imoveis.map((i) => i.codigo)).toEqual(["B-IGUAL"]);
  });

  it("grava no lead do contato a busca e os imóveis oferecidos", async () => {
    await pool.query("delete from imoveis_buscas where organization_id=$1", [a]);

    await crmBuscarImoveis.handler({ ...PEDIDO, campos: { piscina: true } }, contexto(a, contatoA));

    const { rows } = await pool.query(
      "select contact_id, lead_id, criterios, codigos_oferecidos from imoveis_buscas where organization_id=$1",
      [a],
    );
    expect(rows).toEqual([
      {
        contact_id: contatoA,
        lead_id: leadA,
        criterios: { ...PEDIDO, campos: { piscina: true } },
        codigos_oferecidos: ["A-PISCINA"],
      },
    ]);
  });

  it("com o módulo suspenso, recusa e não grava nada", async () => {
    await pool.query("delete from imoveis_buscas where organization_id=$1", [a]);
    await pool.query("update modulos_instalados set estado='suspenso' where modulo='imobiliario'");
    try {
      const r = await crmBuscarImoveis.handler(PEDIDO, contexto(a, contatoA));

      expect(r).toMatchObject({ error: expect.stringContaining("imobiliário") });
      const { rows } = await pool.query("select count(*)::int as n from imoveis_buscas where organization_id=$1", [a]);
      expect(rows[0].n).toBe(0);
    } finally {
      await pool.query("update modulos_instalados set estado='ativo' where modulo='imobiliario'");
    }
  });
});

describe("migration 9724", () => {
  it("está espelhada no baseline (a provisionadora e o reaplicar finais moram no espelho da 9725, M06)", () => {
    const nome = readdirSync("supabase/migrations").find((f) => f.endsWith("_9724_imoveis_buscas_da_lia.sql"));
    const corpo = readFileSync(`supabase/migrations/${nome}`, "utf8").split("\n").slice(1).join("\n");
    const provisionadora = corpo.indexOf("-- ── A provisionadora, agora com a busca da Lia");
    expect(provisionadora).toBeGreaterThan(0);

    // O gatilho das buscas segue no espelho da 9724, inteiro.
    expect(readFileSync("supabase/baseline.sql", "utf8")).toContain(corpo.slice(0, provisionadora).trimEnd());
  });
});

describe("imoveis_buscas pela sessão (RLS)", () => {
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

  it("o corretor lê as buscas da própria imobiliária e não as da outra", async () => {
    await crmBuscarImoveis.handler(PEDIDO, contexto(a, contatoA));
    await crmBuscarImoveis.handler(PEDIDO, contexto(b, contatoB));

    const orgs = await comoUsuario<{ organization_id: string }>(corretorA, "select distinct organization_id from imoveis_buscas");

    expect(orgs.map((o) => o.organization_id)).toEqual([a]);
  });

  it("ninguém grava busca pela sessão: quem grava é a ferramenta, no servidor", async () => {
    await expect(
      comoUsuario(
        corretorA,
        "insert into imoveis_buscas(organization_id,contact_id,criterios,codigos_oferecidos) values($1,$2,'{}','{}')",
        [a, contatoA],
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
});
