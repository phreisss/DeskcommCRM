/**
 * A ANONIMIZAÇÃO ALCANÇA O MÓDULO IMOBILIÁRIO — contra o banco real (ADR-0002,
 * D8; tickets M05 e M06, fechado no M07).
 *
 * Duas tabelas do módulo guardam o que é da pessoa, ligadas ao contato:
 * `imoveis_buscas.criterios` (o que o cliente pediu à Lia) e
 * `imoveis_encaminhamentos.dados` (o nome que ele deu, prazo, financiamento,
 * preferência de visita e, na captação, o endereço do imóvel dele). A
 * provisionadora declara a seção em `modulo_secoes_lgpd` (só quem instala o
 * módulo tem a declaração): anonimizar o contato anula as duas
 * colunas e preserva a linha (datas, quem recebeu, o que foi oferecido), como a
 * cascata de LGPD faz com as atividades.
 *
 * O controle: o cliente que NÃO foi anonimizado continua com tudo.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

const org = randomUUID();
const [maria, joao] = [randomUUID(), randomUUID()];

async function semear(contato: string, nome: string) {
  await pool.query("insert into contacts(id,organization_id,display_name,phone_number) values($1,$2,$3,$4)", [
    contato,
    org,
    nome,
    `+55519${Math.floor(10_000_000 + Math.random() * 89_999_999)}`,
  ]);
  await pool.query("insert into imoveis_buscas(organization_id,contact_id,criterios,codigos_oferecidos) values($1,$2,$3,'{IMV-1}')", [
    org,
    contato,
    { cidade: "Gravataí", quartos_min: 3 },
  ]);
  await pool.query(
    "insert into imoveis_encaminhamentos(organization_id,contact_id,tipo,dados,enviar_em) values($1,$2,'captacao',$3,now())",
    [org, contato, { nome, captacao: { endereco: "Rua das Flores, 100" } }],
  );
}

async function doContato(contato: string) {
  const buscas = await pool.query("select criterios, codigos_oferecidos from imoveis_buscas where contact_id=$1", [contato]);
  const encs = await pool.query("select dados, tipo from imoveis_encaminhamentos where contact_id=$1", [contato]);
  return { buscas: buscas.rows, encaminhamentos: encs.rows };
}

beforeAll(async () => {
  await pool.query("select public.fn_imobiliario_provisionar()");
  await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1,'lgpd-imob','Imob QA','Imob QA')", [org]);
  await semear(maria, "Maria Souza");
  await semear(joao, "João Lima");
});

afterAll(async () => {
  await pool.end();
});

describe("anonimizar o contato alcança o módulo imobiliário", () => {
  it("o módulo declara as duas seções ao ser instalado", async () => {
    const { rows } = await pool.query(
      "select tabela, colunas from modulo_secoes_lgpd where modulo='imobiliario' order by tabela",
    );
    expect(rows).toEqual([
      { tabela: "imoveis_buscas", colunas: ["criterios"] },
      { tabela: "imoveis_encaminhamentos", colunas: ["dados"] },
    ]);
  });

  it("anula o que o cliente pediu e o que ele contou, e preserva a linha", async () => {
    // O caminho real da anonimização (o mesmo que o pedido de LGPD executa).
    await pool.query("select public.fn_lgpd_cascade_redact_contact($1, $2, gen_random_uuid())", [org, maria]);

    expect(await doContato(maria)).toEqual({
      buscas: [{ criterios: null, codigos_oferecidos: ["IMV-1"] }],
      encaminhamentos: [{ dados: null, tipo: "captacao" }],
    });
  });

  it("controle: o outro cliente continua com tudo", async () => {
    expect(await doContato(joao)).toEqual({
      buscas: [{ criterios: { cidade: "Gravataí", quartos_min: 3 }, codigos_oferecidos: ["IMV-1"] }],
      encaminhamentos: [{ dados: { nome: "João Lima", captacao: { endereco: "Rua das Flores, 100" } }, tipo: "captacao" }],
    });
  });
});
