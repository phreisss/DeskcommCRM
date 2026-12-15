import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * IMÓVEIS COM FOTOS — o banco (migration 9719, ticket M02 de docs/imobiliario/tickets.md).
 *
 * Contra o banco real com o `baseline.sql` aplicado; cada sonda reaplica as
 * migrations 9718 e 9719, instala o módulo e desfaz tudo no `rollback`.
 *
 * O que se mede aqui:
 *
 *   - `fn_imobiliario_salvar` grava o item do catálogo e o detalhe do imóvel
 *     JUNTOS, com dinheiro em centavos, `controla_estoque = false` e `ativo`
 *     acompanhando o status (só `disponivel` aparece na busca do agente, que
 *     filtra `ativo = true` — `lib/mcp/tools/comercio.ts`);
 *   - campo obrigatório vazio é recusado pelo banco, não só pela tela;
 *   - "corretor pode cadastrar imóveis": desligada, o banco recusa o corretor;
 *     ligada, aceita. O leitor nunca. Quem liga é o gestor;
 *   - nada de uma imobiliária aparece ou é escrito pela outra.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) throw new Error("TEST_DB_CONTAINER required");
const lerMigration = (sufixo: string) =>
  readFileSync(`supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.endsWith(sufixo))}`, "utf8");
const m01 = lerMigration("_9718_modulo_imobiliario.sql");
const m02 = lerMigration("_9719_imoveis_com_fotos.sql");

const a = "2a000000-0000-4000-8000-0000000000a1";
const b = "2a000000-0000-4000-8000-0000000000b2";
const gestorA = "2a000000-0000-4000-8000-000000000011";
const corretorA = "2a000000-0000-4000-8000-000000000012";
const leitorA = "2a000000-0000-4000-8000-000000000013";
const gestorB = "2a000000-0000-4000-8000-000000000014";
const casaA = "2a000000-0000-4000-8000-000000000021";
const camisetaA = "2a000000-0000-4000-8000-000000000022";
const casaB = "2a000000-0000-4000-8000-000000000023";

function sql(body: string, seed = true): string {
  return execFileSync(
    "docker",
    ["exec", "-i", container!, "psql", "-U", "postgres", "-d", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1", "-f", "-"],
    { encoding: "utf8", input: `begin;\n${m01}\n${m02}\n${seed ? fixtures : ""}\n${body}\nrollback;`, stdio: ["pipe", "pipe", "pipe"] },
  )
    .trim()
    .split("\n")
    .at(-1)!;
}

// Sem PII real: nomes e e-mails sintéticos.
const fixtures = `
select public.fn_imobiliario_provisionar();
insert into public.organizations(id,slug,legal_name,display_name) values
  ('${a}','imob-m02-a','Imobiliaria A','Imob A'),('${b}','imob-m02-b','Imobiliaria B','Imob B');
insert into auth.users(id,email) values
  ('${gestorA}','gestor@imob-m02.invariant.test'),('${corretorA}','corretor@imob-m02.invariant.test'),
  ('${leitorA}','leitor@imob-m02.invariant.test'),('${gestorB}','gestor-b@imob-m02.invariant.test');
insert into public.user_organizations(user_id,organization_id,role,accepted_at) values
  ('${gestorA}','${a}','manager',now()),('${corretorA}','${a}','agent',now()),
  ('${leitorA}','${a}','viewer',now()),('${gestorB}','${b}','manager',now());
insert into public.catalog_products(id,organization_id,codigo,nome,preco_cents,controla_estoque) values
  ('${casaA}','${a}','IMV-1','Casa no Centro',45000000,false),
  ('${camisetaA}','${a}','CAM-1','Camiseta',5000,true),
  ('${casaB}','${b}','IMV-1','Casa da B',30000000,false);
insert into public.imoveis_detalhes(product_id,organization_id,finalidade,tipo,cidade,bairro,quartos) values
  ('${casaA}','${a}','venda','casa','Gravataí','Centro',3),
  ('${casaB}','${b}','venda','casa','Canoas','Centro',2);
`;

function denied(statement: string, code = "42501") {
  return `do $probe$ begin begin ${statement}; exception when sqlstate '${code}' then return; end; raise exception 'Expected SQLSTATE ${code}'; end $probe$; select 'ok';`;
}
function asUser(user: string, statement: string) {
  return `set local role authenticated; select set_config('request.jwt.claims','{"sub":"${user}"}',true); ${statement}`;
}
function afetadas(user: string, dml: string) {
  return sql(asUser(user, `with w as (${dml} returning 1) select count(*) from w;`));
}

const ITEM = `'{"nome":"Apartamento no Bela Vista","descricao":"Sol da manhã","preco_cents":250000}'::jsonb`;
const DETALHE = `'{"finalidade":"aluguel","tipo":"apartamento","cidade":"Porto Alegre","bairro":"Bela Vista","condominio_cents":55000,"quartos":2,"suites":1,"vagas":1,"area_m2":68.5,"link":"https://exemplo.test/ap-1"}'::jsonb`;
const salvar = (ator: string, org: string, id: string | null, item = ITEM, detalhe = DETALHE) =>
  `public.fn_imobiliario_salvar('${ator}','${org}',${id ? `'${id}'` : "null"},${item},${detalhe})`;
const ligarCorretor = (valor: boolean) =>
  asUser(
    gestorA,
    `insert into public.imobiliario_configuracoes(organization_id,corretor_cadastra) values ('${a}',${valor})
      on conflict (organization_id) do update set corretor_cadastra=excluded.corretor_cadastra; reset role;`,
  );

describe("imóveis — salvar grava item e detalhe juntos", () => {
  it("cadastrar cria o item do catálogo e o detalhe, com dinheiro em centavos e sem controle de estoque", () => {
    expect(
      sql(`select ${salvar(gestorA, a, null)} as id \\gset
        select p.nome||'|'||p.preco_cents||'|'||p.controla_estoque||'|'||p.ativo||'|'||d.condominio_cents||'|'||d.status||'|'||d.cidade
          from public.catalog_products p join public.imoveis_detalhes d on d.product_id=p.id
         where p.id = :'id' and p.organization_id='${a}';`),
    ).toBe("Apartamento no Bela Vista|250000|false|true|55000|disponivel|Porto Alegre");
  });

  it("sem código informado, o imóvel ganha um código próprio, único na imobiliária", () => {
    expect(
      sql(`select ${salvar(gestorA, a, null)} as um \\gset
        select ${salvar(gestorA, a, null)} as dois \\gset
        select count(distinct codigo) from public.catalog_products where id in (:'um', :'dois') and codigo like 'IMV-%';`),
    ).toBe("2");
  });

  it("editar troca os campos do item e do detalhe", () => {
    expect(
      sql(`select ${salvar(gestorA, a, casaA)};
        select p.nome||'|'||p.preco_cents||'|'||d.finalidade||'|'||d.quartos from public.catalog_products p
          join public.imoveis_detalhes d on d.product_id=p.id where p.id='${casaA}';`),
    ).toBe("Apartamento no Bela Vista|250000|aluguel|2");
  });

  it("editar não alcança item do catálogo que não é imóvel", () => {
    expect(sql(denied(`perform ${salvar(gestorA, a, camisetaA)}`, "P0002"))).toBe("ok");
    expect(sql(`select nome from public.catalog_products where id='${camisetaA}';`)).toBe("Camiseta");
  });
});

describe("imóveis — campos obrigatórios", () => {
  it("título vazio é recusado", () => {
    expect(sql(denied(`perform ${salvar(gestorA, a, null, `'{"nome":"  ","preco_cents":1}'::jsonb`)}`, "23502"))).toBe("ok");
  });
  it("preço ausente é recusado", () => {
    expect(sql(denied(`perform ${salvar(gestorA, a, null, `'{"nome":"Casa"}'::jsonb`)}`, "23502"))).toBe("ok");
  });
  it("cidade vazia é recusada", () => {
    expect(
      sql(denied(`perform ${salvar(gestorA, a, null, ITEM, `'{"finalidade":"venda","tipo":"casa","cidade":" "}'::jsonb`)}`, "23514")),
    ).toBe("ok");
  });
  it("finalidade ausente é recusada", () => {
    expect(sql(denied(`perform ${salvar(gestorA, a, null, ITEM, `'{"tipo":"casa","cidade":"Canoas"}'::jsonb`)}`, "23502"))).toBe("ok");
  });
});

describe("imóveis — o status decide o que o agente oferece", () => {
  it("vendido, alugado, reservado e inativo saem da busca (ativo = false); disponível volta", () => {
    for (const status of ["vendido", "alugado", "reservado", "inativo"]) {
      expect(
        sql(`select public.fn_imobiliario_mudar_status('${gestorA}','${a}','${casaA}','${status}');
          select d.status||'|'||p.ativo from public.imoveis_detalhes d join public.catalog_products p on p.id=d.product_id where d.product_id='${casaA}';`),
      ).toBe(`${status}|false`);
    }
    expect(
      sql(`select public.fn_imobiliario_mudar_status('${gestorA}','${a}','${casaA}','vendido');
        select public.fn_imobiliario_mudar_status('${gestorA}','${a}','${casaA}','disponivel');
        select ativo from public.catalog_products where id='${casaA}';`),
    ).toBe("t");
  });

  it("status fora do vocabulário é recusado", () => {
    expect(sql(denied(`perform public.fn_imobiliario_mudar_status('${gestorA}','${a}','${casaA}','sumiu')`, "23514"))).toBe("ok");
  });

  it("salvar com status vendido já grava ativo = false", () => {
    expect(
      sql(`select ${salvar(gestorA, a, null, ITEM, `'{"finalidade":"venda","tipo":"casa","cidade":"Canoas","status":"vendido"}'::jsonb`)} as id \\gset
        select ativo from public.catalog_products where id = :'id';`),
    ).toBe("f");
  });
});

describe("imóveis — permissão do corretor", () => {
  it("desligada (o padrão): o banco recusa o corretor, pela função e pela sessão", () => {
    expect(sql(denied(`perform ${salvar(corretorA, a, null)}`))).toBe("ok");
    expect(sql(denied(`perform public.fn_imobiliario_mudar_status('${corretorA}','${a}','${casaA}','vendido')`))).toBe("ok");
    expect(afetadas(corretorA, `update public.imoveis_detalhes set quartos=9 where product_id='${casaA}'`)).toBe("0");
    expect(sql(asUser(corretorA, "select public.fn_imobiliario_posso_cadastrar"+`('${a}');`))).toBe("f");
  });

  it("ligada pelo gestor: o corretor cadastra e edita", () => {
    expect(
      sql(`${ligarCorretor(true)}
        select ${salvar(corretorA, a, null)} as id \\gset
        select public.fn_imobiliario_mudar_status('${corretorA}','${a}', :'id','reservado');
        select count(*) from public.imoveis_detalhes where product_id = :'id' and status='reservado';`),
    ).toBe("1");
    expect(sql(`${ligarCorretor(true)} ${asUser(corretorA, `select public.fn_imobiliario_posso_cadastrar('${a}');`)}`)).toBe("t");
    expect(
      sql(`${ligarCorretor(true)} ${asUser(corretorA, `with w as (update public.imoveis_detalhes set quartos=4 where product_id='${casaA}' returning 1) select count(*) from w;`)}`),
    ).toBe("1");
  });

  it("ligada, o corretor ainda não apaga imóvel e o leitor continua sem cadastrar", () => {
    expect(sql(`${ligarCorretor(true)} ${asUser(corretorA, `with w as (delete from public.imoveis_detalhes where product_id='${casaA}' returning 1) select count(*) from w;`)}`)).toBe("0");
    expect(sql(`${ligarCorretor(true)} ${denied(`perform ${salvar(leitorA, a, null)}`)}`)).toBe("ok");
  });

  it("só o gestor liga a permissão: corretor e leitor não mudam a configuração", () => {
    for (const user of [corretorA, leitorA]) {
      expect(
        sql(asUser(user, denied(`insert into public.imobiliario_configuracoes(organization_id,corretor_cadastra) values ('${a}',true)`))),
      ).toBe("ok");
      expect(
        sql(`${ligarCorretor(false)} ${asUser(user, `with w as (update public.imobiliario_configuracoes set corretor_cadastra=true where organization_id='${a}' returning 1) select count(*) from w;`)}`),
      ).toBe("0");
    }
  });

  it("a configuração da A é lida por quem é da A e por ninguém da B", () => {
    expect(sql(`${ligarCorretor(true)} ${asUser(corretorA, "select count(*) from public.imobiliario_configuracoes;")}`)).toBe("1");
    expect(sql(`${ligarCorretor(true)} ${asUser(gestorB, "select count(*) from public.imobiliario_configuracoes;")}`)).toBe("0");
  });
});

describe("imóveis — isolamento entre imobiliárias", () => {
  it("o gestor da A não cadastra na B nem edita o imóvel da B", () => {
    expect(sql(denied(`perform ${salvar(gestorA, b, null)}`))).toBe("ok");
    expect(sql(denied(`perform ${salvar(gestorA, a, casaB)}`, "P0002"))).toBe("ok");
    expect(sql(denied(`perform public.fn_imobiliario_mudar_status('${gestorA}','${a}','${casaB}','vendido')`, "P0002"))).toBe("ok");
    expect(sql(`select nome||'|'||ativo from public.catalog_products where id='${casaB}';`)).toBe("Casa da B|true");
  });

  it("cada gestor lê só os imóveis da própria imobiliária", () => {
    expect(sql(asUser(gestorA, "select count(*) from public.imoveis_detalhes;"))).toBe("1");
    expect(sql(asUser(gestorB, "select string_agg(cidade, ',') from public.imoveis_detalhes;"))).toBe("Canoas");
  });
});

describe("imóveis — quem executa as funções", () => {
  for (const role of ["anon", "authenticated"]) {
    it(`${role} não executa salvar nem mudar status (só o servidor)`, () => {
      expect(sql(`set local role ${role}; ${denied(`perform ${salvar(gestorA, a, null)}`)}`)).toBe("ok");
      expect(sql(`set local role ${role}; ${denied(`perform public.fn_imobiliario_mudar_status('${gestorA}','${a}','${casaA}','vendido')`)}`)).toBe("ok");
    });
  }

  it("anon não pergunta a permissão", () => {
    expect(sql(`set local role anon; ${denied(`perform public.fn_imobiliario_posso_cadastrar('${a}')`)}`)).toBe("ok");
  });

  it("as migrations sem instalar não criam a tabela de configuração; reinstalar mantém a configuração", () => {
    expect(sql(`select to_regclass('public.imobiliario_configuracoes') is null;`, false)).toBe("t");
    expect(
      sql(`${ligarCorretor(true)} set local role service_role; select public.fn_imobiliario_provisionar(); reset role;
        select corretor_cadastra from public.imobiliario_configuracoes where organization_id='${a}';`),
    ).toBe("t");
  });

  /**
   * A seção e toda função da migration estão no baseline. A cópia LITERAL não:
   * a 9723 (M03) redefiniu a provisionadora e `fn_imobiliario_salvar`, e o
   * baseline guarda só a definição final de cada uma
   * (`tests/unit/baseline-nao-constroi-o-que-derruba.test.ts`). A cópia literal
   * é cobrada da migration mais recente, em `imobiliario-campos.test.ts`.
   */
  it("a migration está espelhada no baseline", () => {
    const baseline = readFileSync("supabase/baseline.sql", "utf8");
    expect(baseline).toContain(m02.split("\n").find((l) => l.startsWith("-- ---- imobiliário"))!);
    for (const [, funcao] of m02.matchAll(/create or replace function (public\.\w+)\(/g)) {
      expect(baseline).toContain(`create or replace function ${funcao}(`);
    }
  });
});
