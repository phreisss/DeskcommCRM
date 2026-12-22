/**
 * A IMPORTAÇÃO DE IMÓVEIS POR PLANILHA — contra o banco real (ticket M04 de
 * docs/imobiliario/tickets.md).
 *
 * `importarPlanilhaDeImoveis` roda com o `SupabaseClient` de mentira feito de
 * `pg` de verdade (`tests/pg-como-supabase.ts`), como a rota a chama: service
 * role, organização e ator vindos da sessão, nunca do arquivo. Cada linha passa
 * por `fn_imobiliario_salvar` — a mesma função do cadastro pela tela.
 *
 * Banco novo por arquivo (`tests/db/banco-limpo-por-arquivo.ts`).
 */
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
  statement_timeout: 10_000,
});
const db = pgComoSupabase(pool);

const a = randomUUID();
const b = randomUUID();
const gestorA = randomUUID();
const gestorB = randomUUID();

const CABECALHO = "Código;Título;Finalidade;Tipo;Cidade;Bairro;Preço;Quartos";

function csv(linhas: string[], cabecalho = CABECALHO): ArrayBuffer {
  return new TextEncoder().encode([cabecalho, ...linhas].join("\r\n")).buffer as ArrayBuffer;
}

const DEZ = Array.from(
  { length: 10 },
  (_, i) => `GRV-${String(i + 1).padStart(2, "0")};Casa ${i + 1};Venda;Casa;Gravataí;Centro;${400 + i}.000,00;3`,
);

async function contarImoveis(org: string): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    "select count(*) as n from imoveis_detalhes where organization_id = $1",
    [org],
  );
  return Number(rows[0]?.n ?? 0);
}

beforeAll(async () => {
  await pool.query("select public.fn_imobiliario_provisionar()");
  await pool.query(
    "insert into modulos_instalados(modulo,estado) values('imobiliario','ativo') on conflict (modulo) do update set estado='ativo'",
  );
  for (const [org, slug] of [[a, "importa-a"], [b, "importa-b"]] as const) {
    await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1,$2,'Imob QA','Imob QA')", [org, slug]);
  }
  for (const [user, org, email] of [
    [gestorA, a, "gestor-a@importa.invariant.test"],
    [gestorB, b, "gestor-b@importa.invariant.test"],
  ] as const) {
    await pool.query("insert into auth.users(id,email) values($1,$2)", [user, email]);
    await pool.query(
      "insert into user_organizations(user_id,organization_id,role,accepted_at) values($1,$2,'manager',now())",
      [user, org],
    );
  }
});

afterAll(async () => {
  await pool.end();
});

describe("importarPlanilhaDeImoveis", () => {
  it("planilha com 10 imóveis novos cria 10 imóveis", async () => {
    const r = await importarPlanilhaDeImoveis(db, {
      orgId: a,
      userId: gestorA,
      nomeDoArquivo: "imoveis.csv",
      bytes: csv(DEZ),
    });

    if (!r.ok) throw new Error(r.mensagem);
    expect(r.resultado).toMatchObject({ total_linhas: 10, criados: 10, atualizados: 0, erros: [] });
    expect(await contarImoveis(a)).toBe(10);
  });

  it("reenviar a mesma planilha com um preço alterado atualiza o imóvel, sem duplicar", async () => {
    const alterada = DEZ.map((l, i) =>
      i === 4 ? "grv-05;Casa 5;Venda;Casa;Gravataí;Centro;399.900,00;3" : l,
    );
    const r = await importarPlanilhaDeImoveis(db, {
      orgId: a,
      userId: gestorA,
      nomeDoArquivo: "imoveis.csv",
      bytes: csv(alterada),
    });

    if (!r.ok) throw new Error(r.mensagem);
    expect(r.resultado).toMatchObject({ criados: 0, atualizados: 10, erros: [] });
    expect(await contarImoveis(a)).toBe(10);
    const { rows } = await pool.query<{ codigo: string; preco_cents: string }>(
      "select codigo, preco_cents from catalog_products where organization_id = $1 and lower(codigo) = 'grv-05'",
      [a],
    );
    expect(rows).toEqual([{ codigo: "GRV-05", preco_cents: "39990000" }]);
  });

  it("coluna com o nome de um campo personalizado preenche esse campo, e a planilha parcial não apaga o resto", async () => {
    const piscina = randomUUID();
    const andar = randomUUID();
    await pool.query(
      "insert into imoveis_campos(id,organization_id,nome,tipo,usar_na_busca,posicao) values($1,$3,'Piscina','sim_nao',true,1),($2,$3,'Andar','numero',false,2)",
      [piscina, andar, a],
    );

    const comCampos = await importarPlanilhaDeImoveis(db, {
      orgId: a,
      userId: gestorA,
      nomeDoArquivo: "campos.csv",
      bytes: csv(["GRV-01;Sim;3"], "Código;Piscina;Andar"),
    });
    if (!comCampos.ok) throw new Error(comCampos.mensagem);
    expect(comCampos.resultado).toMatchObject({ atualizados: 1, erros: [] });

    // Só o preço: o bairro, os quartos e os dois campos ficam como estavam.
    const soPreco = await importarPlanilhaDeImoveis(db, {
      orgId: a,
      userId: gestorA,
      nomeDoArquivo: "precos.xlsx.csv",
      bytes: csv(["GRV-01;410.000"], "Código;Preço"),
    });
    if (!soPreco.ok) throw new Error(soPreco.mensagem);
    expect(soPreco.resultado).toMatchObject({ atualizados: 1, erros: [] });

    const { rows } = await pool.query<{
      preco_cents: string;
      bairro: string | null;
      quartos: number | null;
      piscina: boolean | null;
      andar: string | null;
    }>(
      `select p.preco_cents, d.bairro, d.quartos,
              (select v.valor_bool from imoveis_valores v where v.product_id = p.id and v.campo_id = $2) as piscina,
              (select v.valor_numero from imoveis_valores v where v.product_id = p.id and v.campo_id = $3) as andar
         from catalog_products p join imoveis_detalhes d on d.product_id = p.id
        where p.organization_id = $1 and p.codigo = 'GRV-01'`,
      [a, piscina, andar],
    );
    expect(rows).toEqual([{ preco_cents: "41000000", bairro: "Centro", quartos: 3, piscina: true, andar: "3" }]);
  });

  it("linhas com erro vêm no resultado, as outras entram, e a importação fica registrada", async () => {
    const r = await importarPlanilhaDeImoveis(db, {
      orgId: a,
      userId: gestorA,
      nomeDoArquivo: "lote-dezembro.csv",
      bytes: csv([
        "CNS-01;Apto novo;Aluguel;Apartamento;Canoas;;1.800;2",
        "CNS-02;Apto sem preço;Aluguel;Apartamento;Canoas;;mil e oitocentos;2",
        "CNS-03;Apto sem cidade;Aluguel;Apartamento;;;1.800;2",
      ]),
    });

    if (!r.ok) throw new Error(r.mensagem);
    expect(r.resultado).toMatchObject({ total_linhas: 3, criados: 1, atualizados: 0 });
    expect(r.resultado.erros).toEqual([
      { linha: 3, motivo: 'preço não reconhecido ("mil e oitocentos") — escreva assim: 450.000,00' },
      { linha: 4, motivo: "sem cidade" },
    ]);

    const { rows } = await pool.query(
      `select arquivo, enviado_por_user_id, total_linhas, criados, atualizados, com_erro,
              jsonb_array_length(erros) as erros, created_at > now() - interval '1 minute' as agora
         from imoveis_importacoes where id = $1 and organization_id = $2`,
      [r.resultado.importacao_id, a],
    );
    expect(rows).toEqual([
      {
        arquivo: "lote-dezembro.csv",
        enviado_por_user_id: gestorA,
        total_linhas: 3,
        criados: 1,
        atualizados: 0,
        com_erro: 2,
        erros: 2,
        agora: true,
      },
    ]);
  });

  it("uma imobiliária não alcança a outra: o mesmo código na B cria o imóvel da B e não toca o da A", async () => {
    const antes = await pool.query<{ preco_cents: string }>(
      "select preco_cents from catalog_products where organization_id = $1 and codigo = 'GRV-02'",
      [a],
    );

    const r = await importarPlanilhaDeImoveis(db, {
      orgId: b,
      userId: gestorB,
      nomeDoArquivo: "imoveis-b.csv",
      bytes: csv(["GRV-02;Casa da B;Venda;Casa;Canoas;;1.000,00;1"]),
    });

    if (!r.ok) throw new Error(r.mensagem);
    expect(r.resultado).toMatchObject({ criados: 1, atualizados: 0, erros: [] });
    expect(await contarImoveis(b)).toBe(1);
    const depois = await pool.query<{ preco_cents: string }>(
      "select preco_cents from catalog_products where organization_id = $1 and codigo = 'GRV-02'",
      [a],
    );
    expect(depois.rows).toEqual(antes.rows);
    const { rows: registrosDaB } = await pool.query(
      "select count(*)::int as n from imoveis_importacoes where organization_id = $1",
      [b],
    );
    expect(registrosDaB).toEqual([{ n: 1 }]);
  });
});

describe("imoveis_importacoes pela sessão (RLS)", () => {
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

  it("o gestor lê as importações da própria imobiliária e não as da outra", async () => {
    const orgs = await comoUsuario<{ organization_id: string }>(
      gestorB,
      "select distinct organization_id from imoveis_importacoes",
    );

    expect(orgs.map((o) => o.organization_id)).toEqual([b]);
  });

  it("ninguém grava nem muda o registro pela sessão: quem grava é a rota, no servidor", async () => {
    await expect(
      comoUsuario(gestorA, "insert into imoveis_importacoes(organization_id,arquivo) values($1,'forjado.csv')", [a]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      comoUsuario(gestorA, "update imoveis_importacoes set criados = 999 where organization_id = $1", [a]),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("migration 9727", () => {
  it("está espelhada no baseline (a provisionadora e o reaplicar finais moram no espelho da 9728, M08)", () => {
    const nome = readdirSync("supabase/migrations").find((f) => f.endsWith("_9727_imoveis_importacao_por_planilha.sql"));
    const corpo = readFileSync(`supabase/migrations/${nome}`, "utf8").split("\n").slice(1).join("\n");
    const provisionadora = corpo.indexOf("-- ── A provisionadora, agora com o registro das importações");
    expect(provisionadora).toBeGreaterThan(0);

    // A função das seções de LGPD segue no espelho da 9727, inteira.
    expect(readFileSync("supabase/baseline.sql", "utf8")).toContain(corpo.slice(0, provisionadora).trimEnd());
  });
});
