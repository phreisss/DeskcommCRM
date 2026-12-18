import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * CAMPOS PERSONALIZADOS — o banco (migration 9723, ticket M03 de docs/imobiliario/tickets.md).
 *
 * Contra o banco real com o `baseline.sql` aplicado; cada sonda reaplica as
 * migrations 9718, 9719 e 9723, instala o módulo e desfaz tudo no `rollback`.
 *
 * O que se mede aqui:
 *
 *   - o gestor cria campos dos quatro tipos (sim/não, número, lista, texto);
 *     lista exige opções, os outros não as aceitam, e texto não pode ser "usar
 *     na busca" — pelo banco, não só pela tela;
 *   - `fn_imobiliario_salvar` grava o valor de cada campo junto com o imóvel,
 *     no tipo do campo, e o valor volta igual na leitura;
 *   - lista só aceita as opções cadastradas, pela função e pela sessão;
 *   - apagar o campo apaga o valor dele em todos os imóveis;
 *   - o corretor não cria, não muda nem apaga campo; e nada de uma imobiliária
 *     aparece ou é usado pela outra.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) throw new Error("TEST_DB_CONTAINER required");
const lerMigration = (sufixo: string) =>
  readFileSync(`supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.endsWith(sufixo))}`, "utf8");
const m01 = lerMigration("_9718_modulo_imobiliario.sql");
const m02 = lerMigration("_9719_imoveis_com_fotos.sql");
const m03 = lerMigration("_9723_imoveis_campos_personalizados.sql");

const a = "3a000000-0000-4000-8000-0000000000a1";
const b = "3a000000-0000-4000-8000-0000000000b2";
const gestorA = "3a000000-0000-4000-8000-000000000011";
const corretorA = "3a000000-0000-4000-8000-000000000012";
const gestorB = "3a000000-0000-4000-8000-000000000014";
const casaA = "3a000000-0000-4000-8000-000000000021";
const aptoA = "3a000000-0000-4000-8000-000000000022";
const casaB = "3a000000-0000-4000-8000-000000000023";
const piscina = "3a000000-0000-4000-8000-000000000031";
const andar = "3a000000-0000-4000-8000-000000000032";
const posicaoSol = "3a000000-0000-4000-8000-000000000033";
const obs = "3a000000-0000-4000-8000-000000000034";
const piscinaB = "3a000000-0000-4000-8000-000000000035";

function sql(body: string, seed = true): string {
  return execFileSync(
    "docker",
    ["exec", "-i", container!, "psql", "-U", "postgres", "-d", "postgres", "-qtA", "-v", "ON_ERROR_STOP=1", "-f", "-"],
    {
      encoding: "utf8",
      input: `begin;\n${m01}\n${m02}\n${m03}\n${seed ? fixtures : ""}\n${body}\nrollback;`,
      stdio: ["pipe", "pipe", "pipe"],
    },
  )
    .trim()
    .split("\n")
    .at(-1)!;
}

// Sem PII real: nomes e e-mails sintéticos.
const fixtures = `
select public.fn_imobiliario_provisionar();
insert into public.organizations(id,slug,legal_name,display_name) values
  ('${a}','imob-m03-a','Imobiliaria A','Imob A'),('${b}','imob-m03-b','Imobiliaria B','Imob B');
insert into auth.users(id,email) values
  ('${gestorA}','gestor@imob-m03.invariant.test'),('${corretorA}','corretor@imob-m03.invariant.test'),
  ('${gestorB}','gestor-b@imob-m03.invariant.test');
insert into public.user_organizations(user_id,organization_id,role,accepted_at) values
  ('${gestorA}','${a}','manager',now()),('${corretorA}','${a}','agent',now()),('${gestorB}','${b}','manager',now());
insert into public.catalog_products(id,organization_id,codigo,nome,preco_cents,controla_estoque) values
  ('${casaA}','${a}','IMV-1','Casa no Centro',45000000,false),
  ('${aptoA}','${a}','IMV-2','Apartamento',30000000,false),
  ('${casaB}','${b}','IMV-1','Casa da B',30000000,false);
insert into public.imoveis_detalhes(product_id,organization_id,finalidade,tipo,cidade) values
  ('${casaA}','${a}','venda','casa','Gravataí'),('${aptoA}','${a}','venda','apartamento','Gravataí'),
  ('${casaB}','${b}','venda','casa','Canoas');
insert into public.imoveis_campos(id,organization_id,nome,tipo,opcoes,usar_na_busca,posicao) values
  ('${piscina}','${a}','Piscina','sim_nao',null,true,1),
  ('${andar}','${a}','Andar','numero',null,true,2),
  ('${posicaoSol}','${a}','Posição do sol','lista',array['Manhã','Tarde'],true,3),
  ('${obs}','${a}','Observação interna','texto',null,false,4),
  ('${piscinaB}','${b}','Piscina','sim_nao',null,true,1);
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

const ITEM = `'{"nome":"Casa no Centro","preco_cents":45000000}'::jsonb`;
const detalhe = (campos: string) =>
  `'{"finalidade":"venda","tipo":"casa","cidade":"Gravataí","campos":${campos}}'::jsonb`;
const salvar = (ator: string, org: string, id: string | null, campos: string) =>
  `public.fn_imobiliario_salvar('${ator}','${org}',${id ? `'${id}'` : "null"},${ITEM},${detalhe(campos)})`;
const TODOS = `{"${piscina}":true,"${andar}":12,"${posicaoSol}":"Manhã","${obs}":"Chave na portaria"}`;
const LER_VALORES = (id: string) => `
  select string_agg(c.nome||'='||coalesce(v.valor_bool::text, v.valor_numero::text, v.valor_texto), ';' order by c.posicao)
    from public.imoveis_valores v join public.imoveis_campos c on c.id=v.campo_id where v.product_id='${id}';`;

describe("campos — o gestor cria campos dos quatro tipos", () => {
  it("cria sim/não, número, lista e texto pela sessão", () => {
    expect(
      afetadas(
        gestorA,
        `insert into public.imoveis_campos(organization_id,nome,tipo,opcoes,usar_na_busca) values
          ('${a}','Aceita pet','sim_nao',null,true),('${a}','Distância do mar (m)','numero',null,true),
          ('${a}','Mobília','lista',array['Mobiliado','Semimobiliado','Vazio'],true),('${a}','Ponto de referência','texto',null,false)`,
      ),
    ).toBe("4");
  });

  it("lista sem opções é recusada; opções em campo que não é lista também", () => {
    expect(sql(denied(`insert into public.imoveis_campos(organization_id,nome,tipo) values ('${a}','Vista','lista')`, "23514"))).toBe("ok");
    expect(
      sql(denied(`insert into public.imoveis_campos(organization_id,nome,tipo,opcoes) values ('${a}','Vista','lista','{}')`, "23514")),
    ).toBe("ok");
    expect(
      sql(denied(`insert into public.imoveis_campos(organization_id,nome,tipo,opcoes) values ('${a}','Elevador','sim_nao',array['a'])`, "23514")),
    ).toBe("ok");
  });

  it("campo de texto não pode ser 'usar na busca'", () => {
    expect(
      sql(denied(`insert into public.imoveis_campos(organization_id,nome,tipo,usar_na_busca) values ('${a}','Nota','texto',true)`, "23514")),
    ).toBe("ok");
  });

  it("tipo fora do vocabulário é recusado", () => {
    expect(sql(denied(`insert into public.imoveis_campos(organization_id,nome,tipo) values ('${a}','Data','data')`, "23514"))).toBe("ok");
  });

  it("dois campos com o mesmo nome na mesma imobiliária não (maiúscula não conta); em imobiliárias diferentes sim", () => {
    expect(sql(denied(`insert into public.imoveis_campos(organization_id,nome,tipo) values ('${a}',' piscina ','sim_nao')`, "23505"))).toBe("ok");
    expect(sql(`select count(*) from public.imoveis_campos where lower(nome)='piscina';`)).toBe("2");
  });

  it("o tipo do campo não muda depois de criado", () => {
    expect(sql(denied(`update public.imoveis_campos set tipo='texto', usar_na_busca=false where id='${andar}'`, "23514"))).toBe("ok");
  });

  it("tirar da lista uma opção que algum imóvel usa é recusado; tirar uma que ninguém usa, não", () => {
    expect(
      sql(`select ${salvar(gestorA, a, casaA, `{"${posicaoSol}":"Manhã"}`)};
        ${denied(`update public.imoveis_campos set opcoes=array['Tarde'] where id='${posicaoSol}'`, "23514")}`),
    ).toBe("ok");
    expect(
      sql(`select ${salvar(gestorA, a, casaA, `{"${posicaoSol}":"Manhã"}`)};
        update public.imoveis_campos set opcoes=array['Manhã','Noite'] where id='${posicaoSol}';
        select array_to_string(opcoes, ',') from public.imoveis_campos where id='${posicaoSol}';`),
    ).toBe("Manhã,Noite");
  });
});

describe("campos — os valores entram com o imóvel e voltam iguais", () => {
  it("salvar grava um valor de cada tipo, e a leitura devolve os mesmos valores", () => {
    expect(sql(`select ${salvar(gestorA, a, casaA, TODOS)}; ${LER_VALORES(casaA)}`)).toBe(
      "Piscina=true;Andar=12;Posição do sol=Manhã;Observação interna=Chave na portaria",
    );
  });

  it("cadastrar um imóvel novo já com os valores", () => {
    expect(sql(`select ${salvar(gestorA, a, null, TODOS)} as id \\gset
      select count(*) from public.imoveis_valores where product_id = :'id';`)).toBe("4");
  });

  it("editar substitui os valores; valor vazio ou nulo tira o valor; sem a chave 'campos' nada muda", () => {
    expect(
      sql(`select ${salvar(gestorA, a, casaA, TODOS)};
        select ${salvar(gestorA, a, casaA, `{"${piscina}":false,"${andar}":null,"${posicaoSol}":"","${obs}":"  "}`)};
        ${LER_VALORES(casaA)}`),
    ).toBe("Piscina=false");
    expect(
      sql(`select ${salvar(gestorA, a, casaA, TODOS)};
        select public.fn_imobiliario_salvar('${gestorA}','${a}','${casaA}',${ITEM},'{"finalidade":"venda","tipo":"casa","cidade":"Gravataí"}'::jsonb);
        select count(*) from public.imoveis_valores where product_id='${casaA}';`),
    ).toBe("4");
  });

  it("valor no tipo errado é recusado (número com texto, sim/não com texto)", () => {
    expect(sql(denied(`perform ${salvar(gestorA, a, casaA, `{"${andar}":"doze"}`)}`, "22P02"))).toBe("ok");
    expect(sql(denied(`perform ${salvar(gestorA, a, casaA, `{"${piscina}":"talvez"}`)}`, "22P02"))).toBe("ok");
  });

  it("campo que não existe nesta imobiliária é recusado — inclusive o campo da outra", () => {
    expect(sql(denied(`perform ${salvar(gestorA, a, casaA, `{"${piscinaB}":true}`)}`, "22023"))).toBe("ok");
    expect(sql(denied(`perform ${salvar(gestorA, a, casaA, `{"nao-e-uuid":true}`)}`, "22023"))).toBe("ok");
  });
});

describe("campos — lista só aceita as opções cadastradas", () => {
  it("pela função de salvar", () => {
    expect(sql(denied(`perform ${salvar(gestorA, a, casaA, `{"${posicaoSol}":"Noite"}`)}`, "23514"))).toBe("ok");
  });

  it("pela sessão, direto na tabela de valores", () => {
    expect(
      sql(asUser(gestorA, denied(`insert into public.imoveis_valores(product_id,organization_id,campo_id,valor_texto) values ('${casaA}','${a}','${posicaoSol}','Noite')`, "23514"))),
    ).toBe("ok");
  });

  it("o valor de um campo da outra imobiliária não entra nem pelo servidor", () => {
    expect(
      sql(denied(`insert into public.imoveis_valores(product_id,organization_id,campo_id,valor_bool) values ('${casaA}','${a}','${piscinaB}',true)`, "23514")),
    ).toBe("ok");
  });
});

describe("campos — apagar", () => {
  it("apagar o campo apaga o valor dele em todos os imóveis, e os outros valores ficam", () => {
    expect(
      sql(`select ${salvar(gestorA, a, casaA, TODOS)}; select ${salvar(gestorA, a, aptoA, TODOS)};
        ${asUser(gestorA, `delete from public.imoveis_campos where id='${piscina}';`)} reset role;
        select (select count(*) from public.imoveis_valores where campo_id='${piscina}')||'|'||
               (select count(*) from public.imoveis_valores where product_id in ('${casaA}','${aptoA}'));`),
    ).toBe("0|6");
  });

  it("apagar o imóvel apaga os valores dele", () => {
    expect(
      sql(`select ${salvar(gestorA, a, casaA, TODOS)}; delete from public.catalog_products where id='${casaA}';
        select count(*) from public.imoveis_valores where product_id='${casaA}';`),
    ).toBe("0");
  });
});

describe("campos — o corretor não mexe nos campos", () => {
  it("não cria campo", () => {
    expect(
      sql(asUser(corretorA, denied(`insert into public.imoveis_campos(organization_id,nome,tipo) values ('${a}','Varanda','sim_nao')`))),
    ).toBe("ok");
  });

  it("não muda, não reordena e não apaga campo (nenhuma linha afetada)", () => {
    expect(afetadas(corretorA, `update public.imoveis_campos set nome='X' where id='${piscina}'`)).toBe("0");
    expect(afetadas(corretorA, `delete from public.imoveis_campos where id='${piscina}'`)).toBe("0");
    expect(sql(asUser(corretorA, `select public.fn_imobiliario_ordenar_campos('${a}', array['${obs}','${piscina}']::uuid[]);`))).toBe("0");
  });

  it("lê os campos da imobiliária (o formulário precisa deles)", () => {
    expect(sql(asUser(corretorA, "select count(*) from public.imoveis_campos;"))).toBe("4");
  });

  it("com 'corretor pode cadastrar' ligada, preenche os valores ao salvar o imóvel", () => {
    expect(
      sql(`insert into public.imobiliario_configuracoes(organization_id,corretor_cadastra) values ('${a}',true);
        select ${salvar(corretorA, a, casaA, `{"${piscina}":true}`)}; ${LER_VALORES(casaA)}`),
    ).toBe("Piscina=true");
  });
});

describe("campos — ordem", () => {
  it("o gestor reordena: a posição segue a ordem da lista enviada", () => {
    expect(
      sql(`${asUser(gestorA, `select public.fn_imobiliario_ordenar_campos('${a}', array['${obs}','${andar}','${posicaoSol}','${piscina}']::uuid[]);`)}
        reset role; select string_agg(nome, ',' order by posicao) from public.imoveis_campos where organization_id='${a}';`),
    ).toBe("Observação interna,Andar,Posição do sol,Piscina");
  });

  it("reordenar com a organização da outra imobiliária não mexe em nada", () => {
    expect(sql(asUser(gestorB, `select public.fn_imobiliario_ordenar_campos('${a}', array['${obs}']::uuid[]);`))).toBe("0");
  });
});

describe("campos — isolamento entre imobiliárias", () => {
  it("cada gestor lê só os campos e os valores da própria imobiliária", () => {
    expect(
      sql(`select ${salvar(gestorA, a, casaA, TODOS)}; ${asUser(gestorB, "select (select count(*) from public.imoveis_campos)||'|'||(select count(*) from public.imoveis_valores);")}`),
    ).toBe("1|0");
  });

  it("o gestor da B não cria campo na A nem apaga o campo da A", () => {
    expect(
      sql(asUser(gestorB, denied(`insert into public.imoveis_campos(organization_id,nome,tipo) values ('${a}','Intruso','sim_nao')`))),
    ).toBe("ok");
    expect(afetadas(gestorB, `delete from public.imoveis_campos where id='${piscina}'`)).toBe("0");
  });

  it("anon não lê campo nem valor", () => {
    expect(sql(`set local role anon; ${denied("perform 1 from public.imoveis_campos")}`)).toBe("ok");
    expect(sql(`set local role anon; ${denied("perform 1 from public.imoveis_valores")}`)).toBe("ok");
  });
});

describe("campos — o módulo", () => {
  it("a migration está espelhada no baseline (a provisionadora e o reaplicar finais moram no espelho da 9724, M05)", () => {
    const baseline = readFileSync("supabase/baseline.sql", "utf8");
    const corpo = m03.split("\n").slice(1).join("\n");
    const provisionadora = corpo.indexOf("-- ── A provisionadora, agora com os campos personalizados");
    const gravar = corpo.indexOf("-- ── Gravar o imóvel: item + detalhe + valores");
    const reaplicar = corpo.indexOf("-- ── Quem já instalou recebe as tabelas novas agora");
    expect([provisionadora, gravar, reaplicar].every((i) => i > 0)).toBe(true);
    // Os gatilhos, a gravação e a ordem dos campos seguem no espelho da 9723, inteiros.
    expect(baseline).toContain(corpo.slice(0, provisionadora).trimEnd());
    expect(baseline).toContain(corpo.slice(gravar, reaplicar).trimEnd());
  });

  it("as migrations sem instalar não criam as tabelas; reinstalar mantém campos e valores", () => {
    expect(sql(`select to_regclass('public.imoveis_campos') is null and to_regclass('public.imoveis_valores') is null;`, false)).toBe("t");
    expect(
      sql(`select ${salvar(gestorA, a, casaA, TODOS)}; select public.fn_imobiliario_provisionar();
        select (select count(*) from public.imoveis_campos)||'|'||(select count(*) from public.imoveis_valores);`),
    ).toBe("5|4");
  });
});
