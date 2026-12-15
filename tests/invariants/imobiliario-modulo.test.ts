import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * MÓDULO OPCIONAL `imobiliario` (migration 9718, ticket M01 de
 * docs/imobiliario/tickets.md).
 *
 * Contra o banco real com o `baseline.sql` aplicado. Cada sonda reaplica a
 * migration (idempotência), instala a tabela pela provisionadora e desfaz tudo
 * no `rollback`. Duas imobiliárias, A e B, em todas as sondas: nenhum dado de
 * uma aparece para a outra (regra 4 dos tickets).
 *
 * `imoveis_detalhes` é 1:1 com um item de `catalog_products` (o preço, o código
 * e a descrição moram no item; aqui moram os campos de imóvel). Leitura: quem é
 * da imobiliária. Escrita: `manager` para cima — o ticket M02 decide se o
 * corretor também pode.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) throw new Error("TEST_DB_CONTAINER required");
const migrationPath = `supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.endsWith("_9718_modulo_imobiliario.sql"))}`;
const migration = readFileSync(migrationPath, "utf8");

const a = "1a000000-0000-4000-8000-0000000000a1";
const b = "1a000000-0000-4000-8000-0000000000b2";
const gestorA = "1a000000-0000-4000-8000-000000000011";
const corretorA = "1a000000-0000-4000-8000-000000000012";
const leitorA = "1a000000-0000-4000-8000-000000000013";
const plataforma = "1a000000-0000-4000-8000-000000000019";
const casaA = "1a000000-0000-4000-8000-000000000021";
const aptoA = "1a000000-0000-4000-8000-000000000022";
const casaB = "1a000000-0000-4000-8000-000000000023";

function sql(body: string, seed = true): string {
  return execFileSync(
    "docker",
    ["exec", "-i", container!, "psql", "-U", "postgres", "-d", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1", "-f", "-"],
    { encoding: "utf8", input: `begin;\n${migration}\n${seed ? fixtures : ""}\n${body}\nrollback;`, stdio: ["pipe", "pipe", "pipe"] },
  )
    .trim()
    .split("\n")
    .at(-1)!;
}

// Sem PII real: nomes e e-mails sintéticos.
const fixtures = `
select public.fn_imobiliario_provisionar();
insert into public.organizations(id,slug,legal_name,display_name) values
  ('${a}','imob-m01-a','Imobiliaria A','Imob A'),('${b}','imob-m01-b','Imobiliaria B','Imob B');
insert into auth.users(id,email) values
  ('${gestorA}','gestor@imob-m01.invariant.test'),
  ('${corretorA}','corretor@imob-m01.invariant.test'),
  ('${leitorA}','leitor@imob-m01.invariant.test');
insert into public.user_organizations(user_id,organization_id,role,accepted_at) values
  ('${gestorA}','${a}','manager',now()),('${corretorA}','${a}','agent',now()),('${leitorA}','${a}','viewer',now());
insert into public.catalog_products(id,organization_id,codigo,nome,preco_cents,controla_estoque) values
  ('${casaA}','${a}','IMV-1','Casa no Centro',45000000,false),
  ('${aptoA}','${a}','IMV-2','Apartamento 2 quartos',180000,false),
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
/** Quantas linhas a escrita da sessão afetou (RLS que filtra conta como 0). */
function afetadas(user: string, dml: string) {
  return sql(asUser(user, `with w as (${dml} returning 1) select count(*) from w;`));
}
const novoDetalhe = (org: string, produto: string) =>
  `insert into public.imoveis_detalhes(product_id,organization_id,finalidade,tipo,cidade) values ('${produto}','${org}','aluguel','apartamento','Cachoeirinha')`;

describe("módulo imobiliário — tabela só existe com o módulo instalado", () => {
  it("a migration não cria tabela sem instalar, reaplica sem erro e está no baseline", () => {
    // A seção e toda função estão no baseline; a cópia literal não — a
    // provisionadora foi redefinida depois (9719, 9723) e o baseline guarda só a
    // definição final (tests/unit/baseline-nao-constroi-o-que-derruba.test.ts).
    const baseline = readFileSync("supabase/baseline.sql", "utf8");
    expect(baseline).toContain(migration.split("\n").find((l) => l.startsWith("-- ---- imobiliário"))!);
    for (const [, funcao] of migration.matchAll(/create or replace function (public\.\w+)\(/g)) {
      expect(baseline).toContain(`create or replace function ${funcao}(`);
    }
    expect(sql(`${migration}\nselect to_regclass('public.imoveis_detalhes') is null;`, false)).toBe("t");
  });

  it("a instalação pela porta oficial (fn_modulo_instalar, a de /admin/modulos) cria a tabela e o módulo fica ativo", () => {
    expect(
      sql(
        `insert into auth.users(id,email) values ('${plataforma}','dono@imob-m01.invariant.test');
        insert into public.platform_admins(user_id, granted_by, scope, mfa_required, reason)
          values ('${plataforma}','${plataforma}','full',false,'Teste do módulo imobiliário')
          on conflict (user_id) do update set revoked_at=null, scope='full';
        select public.fn_modulo_instalar('${plataforma}', gen_random_uuid(), 'imobiliario');
        select to_regclass('public.imoveis_detalhes') is not null
          and exists(select 1 from public.modulos_instalados where modulo='imobiliario' and estado='ativo');`,
        false,
      ),
    ).toBe("t");
  });

  it("reinstalar não dá erro nem apaga imóvel cadastrado", () => {
    expect(
      sql(`set local role service_role;
        select public.fn_imobiliario_provisionar();
        select public.fn_imobiliario_provisionar();
        reset role;
        select count(*) from public.imoveis_detalhes;`),
    ).toBe("2");
  });

  for (const role of ["anon", "authenticated"]) {
    it(`${role} não executa fn_imobiliario_provisionar (só service_role)`, () => {
      expect(sql(`set local role ${role}; ${denied("perform public.fn_imobiliario_provisionar()")}`)).toBe("ok");
    });
  }
});

describe("módulo imobiliário — leitura da imobiliária, escrita conforme o papel", () => {
  it("cada papel da imobiliária A lê o imóvel de A e nenhum da B", () => {
    for (const user of [gestorA, corretorA, leitorA]) {
      // Contagem positiva antes da recusa: isolamento por ausência de fixture não vale.
      expect(sql(asUser(user, "select count(*) from public.imoveis_detalhes;"))).toBe("1");
      expect(sql(asUser(user, `select count(*) from public.imoveis_detalhes where organization_id='${b}';`))).toBe("0");
    }
  });

  it("o gestor (manager) cadastra, edita e apaga imóvel da própria imobiliária", () => {
    expect(afetadas(gestorA, novoDetalhe(a, aptoA))).toBe("1");
    expect(afetadas(gestorA, `update public.imoveis_detalhes set quartos=4 where product_id='${casaA}'`)).toBe("1");
    expect(afetadas(gestorA, `delete from public.imoveis_detalhes where product_id='${casaA}'`)).toBe("1");
  });

  for (const [papel, user] of [
    ["corretor (agent)", corretorA],
    ["leitor (viewer)", leitorA],
  ] as const) {
    it(`o ${papel} não cadastra, não edita e não apaga imóvel`, () => {
      expect(sql(asUser(user, denied(novoDetalhe(a, aptoA))))).toBe("ok");
      expect(afetadas(user, `update public.imoveis_detalhes set quartos=9 where product_id='${casaA}'`)).toBe("0");
      expect(afetadas(user, `delete from public.imoveis_detalhes where product_id='${casaA}'`)).toBe("0");
      expect(sql(`select quartos from public.imoveis_detalhes where product_id='${casaA}';`)).toBe("3");
    });
  }

  it("o gestor de A não escreve na B: nem com o organization_id da B, nem no imóvel da B", () => {
    expect(sql(asUser(gestorA, denied(novoDetalhe(b, casaB))))).toBe("ok");
    expect(afetadas(gestorA, `update public.imoveis_detalhes set quartos=9 where product_id='${casaB}'`)).toBe("0");
    expect(afetadas(gestorA, `delete from public.imoveis_detalhes where product_id='${casaB}'`)).toBe("0");
  });

  it("o detalhe não pendura em item do catálogo de outra imobiliária, nem pelo servidor", () => {
    expect(sql(denied(novoDetalhe(a, casaB), "23503"))).toBe("ok");
  });

  it("o vínculo com o item e a imobiliária não muda depois de criado", () => {
    expect(sql(denied(`update public.imoveis_detalhes set product_id='${aptoA}' where product_id='${casaA}'`, "23514"))).toBe("ok");
    expect(sql(denied(`update public.imoveis_detalhes set organization_id='${b}' where product_id='${casaA}'`, "23514"))).toBe("ok");
  });

  it("apagar o item do catálogo apaga o detalhe do imóvel", () => {
    expect(sql(`delete from public.catalog_products where id='${casaA}'; select count(*) from public.imoveis_detalhes where product_id='${casaA}';`)).toBe("0");
  });
});

describe("módulo imobiliário — vocabulário e valores", () => {
  it("finalidade, tipo e status fora do vocabulário são recusados", () => {
    expect(sql(denied(`update public.imoveis_detalhes set finalidade='permuta' where product_id='${casaA}'`, "23514"))).toBe("ok");
    expect(sql(denied(`update public.imoveis_detalhes set tipo='castelo' where product_id='${casaA}'`, "23514"))).toBe("ok");
    expect(sql(denied(`update public.imoveis_detalhes set status='sumiu' where product_id='${casaA}'`, "23514"))).toBe("ok");
  });

  it("imóvel nasce disponível", () => {
    expect(sql(`select status from public.imoveis_detalhes where product_id='${casaA}';`)).toBe("disponivel");
  });

  it("condomínio em centavos e contagens não aceitam negativo; cidade vazia é recusada", () => {
    expect(sql(denied(`update public.imoveis_detalhes set condominio_cents=-1 where product_id='${casaA}'`, "23514"))).toBe("ok");
    expect(sql(denied(`update public.imoveis_detalhes set vagas=-1 where product_id='${casaA}'`, "23514"))).toBe("ok");
    expect(sql(denied(`update public.imoveis_detalhes set cidade='  ' where product_id='${casaA}'`, "23514"))).toBe("ok");
    // Controle positivo: valores válidos entram.
    expect(
      sql(`update public.imoveis_detalhes set condominio_cents=45000, vagas=2, suites=1, area_m2=120.5, link='https://exemplo.test/imovel/1' where product_id='${casaA}';
        select condominio_cents || ':' || vagas from public.imoveis_detalhes where product_id='${casaA}';`),
    ).toBe("45000:2");
  });

  it("link só com http ou https", () => {
    expect(sql(denied(`update public.imoveis_detalhes set link='javascript:alert(1)' where product_id='${casaA}'`, "23514"))).toBe("ok");
  });
});
