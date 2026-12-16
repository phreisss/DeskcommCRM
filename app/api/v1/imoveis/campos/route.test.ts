/**
 * A API DOS CAMPOS PERSONALIZADOS (ticket M03) — o contrato das rotas, com o banco de mentira.
 *
 * O que o banco decide (só manager escreve, lista só com as opções, apagar o
 * campo apaga os valores, tipo imutável) é provado em
 * `tests/invariants/imobiliario-campos.test.ts`. Aqui: só o gestor passa pela
 * porta de escrita; a organização vem da SESSÃO; o corpo inválido volta com a
 * mensagem de cada campo; a recusa do banco vira mensagem; e toda mudança é auditada.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireRole: vi.fn(),
  moduloLigado: vi.fn(),
  audit: vi.fn(async () => undefined),
  sessao: null as unknown,
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.requireRole }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: m.moduloLigado }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => m.sessao) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: vi.fn(async () => null),
}));

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const CAMPO = "55555555-5555-4555-8555-555555555555";
const OUTRO = "66666666-6666-4666-8666-666666666666";

const LISTA = {
  id: CAMPO,
  nome: "Posição do sol",
  tipo: "lista",
  opcoes: ["Manhã", "Tarde"],
  usar_na_busca: true,
  posicao: 1,
};

function comPapel(role: "admin" | "manager" | "agent" | "viewer") {
  m.requireRole.mockImplementation(async (minimo: string) => {
    const rank = { viewer: 1, agent: 2, manager: 3, admin: 4 } as const;
    if (rank[role] < rank[minimo as keyof typeof rank]) {
      return { ok: false, response: new Response(null, { status: 403 }) };
    }
    return { ok: true, user: { id: USER, idioma: "pt-BR" }, org: { orgId: ORG, role } };
  });
}

/**
 * Um banco de mentira que grava cada chamada: tabela, operação, valores e
 * filtros, e devolve o resultado configurado para aquela operação.
 */
interface Chamada {
  tabela: string;
  op: string;
  valor?: unknown;
  eqs: Array<[string, unknown]>;
}
function sessaoFalsa(respostas: Record<string, { data?: unknown; error?: unknown; count?: number }>) {
  const chamadas: Chamada[] = [];
  const rpcs: Array<[string, unknown]> = [];
  const from = (tabela: string) => {
    const c: Chamada = { tabela, op: "select", eqs: [] };
    chamadas.push(c);
    const resposta = () => respostas[`${tabela}.${c.op}`] ?? { data: null, error: null };
    const q: Record<string, unknown> = {};
    for (const op of ["insert", "update", "delete"]) {
      q[op] = (valor?: unknown) => {
        c.op = op;
        c.valor = valor;
        return q;
      };
    }
    q.select = () => q;
    q.eq = (col: string, v: unknown) => {
      c.eqs.push([col, v]);
      return q;
    };
    q.order = () => q;
    q.limit = () => q;
    q.single = async () => resposta();
    q.maybeSingle = async () => resposta();
    q.then = (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
      Promise.resolve(resposta()).then(ok, erro);
    return q;
  };
  return {
    chamadas,
    rpcs,
    cliente: {
      from,
      rpc: async (nome: string, args: unknown) => {
        rpcs.push([nome, args]);
        return respostas[`rpc.${nome}`] ?? { data: 0, error: null };
      },
    },
  };
}

function pedido(url: string, metodo: string, corpo?: unknown): NextRequest {
  return new NextRequest(`http://localhost${url}`, {
    method: metodo,
    ...(corpo === undefined
      ? {}
      : { body: JSON.stringify(corpo), headers: { "content-type": "application/json" } }),
  });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

let banco: ReturnType<typeof sessaoFalsa>;
function usar(respostas: Parameters<typeof sessaoFalsa>[0]) {
  banco = sessaoFalsa(respostas);
  m.sessao = banco.cliente;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.moduloLigado.mockResolvedValue(true);
  comPapel("manager");
  usar({});
});

describe("GET /api/v1/imoveis/campos", () => {
  it("o corretor lê os campos da organização ativa (o formulário precisa deles)", async () => {
    comPapel("agent");
    usar({ "imoveis_campos.select": { data: [LISTA], error: null } });
    const { GET } = await import("./route");

    const r = await GET();

    expect(r.status).toBe(200);
    expect((await r.json()).data).toEqual([LISTA]);
    expect(banco.chamadas[0]!.eqs).toContainEqual(["organization_id", ORG]);
  });

  it("sem o módulo instalado, 404", async () => {
    m.moduloLigado.mockResolvedValue(false);
    const { GET } = await import("./route");

    expect((await GET()).status).toBe(404);
  });
});

describe("POST /api/v1/imoveis/campos — criar", () => {
  it("o corretor não cria campo: 403 sem ir ao banco", async () => {
    comPapel("agent");
    const { POST } = await import("./route");

    const r = await POST(pedido("/api/v1/imoveis/campos", "POST", { nome: "Varanda", tipo: "sim_nao" }));

    expect(r.status).toBe(403);
    expect(m.requireRole).toHaveBeenCalledWith("manager", expect.anything());
    expect(banco.chamadas).toHaveLength(0);
  });

  it("grava na organização da SESSÃO (nunca a do corpo) e audita", async () => {
    usar({
      "imoveis_campos.select": { data: null, error: null, count: 3 },
      "imoveis_campos.insert": { data: LISTA, error: null },
    });
    const { POST } = await import("./route");

    const r = await POST(
      pedido("/api/v1/imoveis/campos", "POST", {
        nome: "Posição do sol",
        tipo: "lista",
        opcoes: ["Manhã", "Tarde"],
        usar_na_busca: true,
        organization_id: OUTRA_ORG,
      }),
    );

    expect(r.status).toBe(201);
    const insercao = banco.chamadas.find((c) => c.op === "insert")!;
    expect(insercao.valor).toEqual({
      organization_id: ORG,
      nome: "Posição do sol",
      tipo: "lista",
      opcoes: ["Manhã", "Tarde"],
      usar_na_busca: true,
    });
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "imovel.campo_created",
        organizationId: ORG,
        resourceType: "imoveis_campos",
        resourceId: CAMPO,
        metadata: { nome: "Posição do sol", tipo: "lista" },
      }),
    );
  });

  it("texto com 'usar na busca' e nome de campo-base: 422 com a mensagem de cada campo", async () => {
    const { POST } = await import("./route");

    const r1 = await POST(
      pedido("/api/v1/imoveis/campos", "POST", { nome: "Nota", tipo: "texto", usar_na_busca: true }),
    );
    const r2 = await POST(pedido("/api/v1/imoveis/campos", "POST", { nome: "Quartos", tipo: "numero" }));

    expect(r1.status).toBe(422);
    expect((await r1.json()).error.details).toEqual({ usar_na_busca: "Campo de texto não entra na busca." });
    expect((await r2.json()).error.details).toEqual({ nome: "Esse nome já é de um campo-base." });
    expect(banco.chamadas.filter((c) => c.op === "insert")).toHaveLength(0);
  });

  it("nome repetido: o banco diz 23505 e a rota responde 409 no campo nome, sem auditoria", async () => {
    usar({
      "imoveis_campos.select": { data: null, error: null, count: 1 },
      "imoveis_campos.insert": { data: null, error: { code: "23505", message: "duplicate" } },
    });
    const { POST } = await import("./route");

    const r = await POST(pedido("/api/v1/imoveis/campos", "POST", { nome: "Piscina", tipo: "sim_nao" }));

    expect(r.status).toBe(409);
    expect((await r.json()).error.details).toEqual({ nome: "Já existe um campo com esse nome." });
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("no teto de 50 campos, recusa criar o 51º", async () => {
    usar({ "imoveis_campos.select": { data: null, error: null, count: 50 } });
    const { POST } = await import("./route");

    const r = await POST(pedido("/api/v1/imoveis/campos", "POST", { nome: "Varanda", tipo: "sim_nao" }));

    expect(r.status).toBe(422);
    expect(banco.chamadas.filter((c) => c.op === "insert")).toHaveLength(0);
  });
});

describe("PUT /api/v1/imoveis/campos/:id — editar", () => {
  it("valida com o tipo GRAVADO (o tipo não muda) e grava nome, opções e busca", async () => {
    usar({
      "imoveis_campos.select": { data: LISTA, error: null },
      "imoveis_campos.update": { data: { ...LISTA, opcoes: ["Manhã", "Tarde", "Noite"] }, error: null },
    });
    const { PUT } = await import("./[id]/route");

    const r = await PUT(
      pedido(`/api/v1/imoveis/campos/${CAMPO}`, "PUT", {
        nome: "Posição do sol",
        tipo: "texto",
        opcoes: ["Manhã", "Tarde", "Noite"],
        usar_na_busca: true,
      }),
      params(CAMPO),
    );

    expect(r.status).toBe(200);
    const atualizacao = banco.chamadas.find((c) => c.op === "update")!;
    expect(atualizacao.valor).toMatchObject({
      nome: "Posição do sol",
      opcoes: ["Manhã", "Tarde", "Noite"],
      usar_na_busca: true,
    });
    expect(atualizacao.valor).not.toHaveProperty("tipo");
    expect(atualizacao.eqs).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["id", CAMPO],
      ]),
    );
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "imovel.campo_updated" }));
  });

  it("tirar uma opção em uso: o banco diz 23514 e a rota explica, com 409", async () => {
    usar({
      "imoveis_campos.select": { data: LISTA, error: null },
      "imoveis_campos.update": {
        data: null,
        error: { code: "23514", message: "imovel_campo_opcao_em_uso" },
      },
    });
    const { PUT } = await import("./[id]/route");

    const r = await PUT(
      pedido(`/api/v1/imoveis/campos/${CAMPO}`, "PUT", { nome: "Sol", opcoes: ["Tarde"] }),
      params(CAMPO),
    );

    expect(r.status).toBe(409);
    expect((await r.json()).error.details).toHaveProperty("opcoes");
  });

  it("campo de outra organização (ou inexistente): 404", async () => {
    usar({ "imoveis_campos.select": { data: null, error: null } });
    const { PUT } = await import("./[id]/route");

    const r = await PUT(
      pedido(`/api/v1/imoveis/campos/${OUTRO}`, "PUT", { nome: "X" }),
      params(OUTRO),
    );

    expect(r.status).toBe(404);
  });
});

describe("DELETE /api/v1/imoveis/campos/:id — apagar", () => {
  it("apaga o campo da organização da sessão e audita quantos valores saíram junto", async () => {
    usar({
      "imoveis_campos.select": { data: LISTA, error: null },
      "imoveis_valores.select": { data: null, error: null, count: 7 },
      "imoveis_campos.delete": { data: [{ id: CAMPO }], error: null },
    });
    const { DELETE } = await import("./[id]/route");

    const r = await DELETE(pedido(`/api/v1/imoveis/campos/${CAMPO}`, "DELETE"), params(CAMPO));

    expect(r.status).toBe(200);
    const apagar = banco.chamadas.find((c) => c.op === "delete")!;
    expect(apagar.eqs).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["id", CAMPO],
      ]),
    );
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "imovel.campo_deleted",
        resourceId: CAMPO,
        metadata: { nome: "Posição do sol", valores_apagados: 7 },
      }),
    );
  });

  it("o corretor não apaga: 403", async () => {
    comPapel("agent");
    const { DELETE } = await import("./[id]/route");

    const r = await DELETE(pedido(`/api/v1/imoveis/campos/${CAMPO}`, "DELETE"), params(CAMPO));

    expect(r.status).toBe(403);
    expect(banco.chamadas).toHaveLength(0);
  });
});

describe("PUT /api/v1/imoveis/campos/ordem — reordenar", () => {
  it("manda a lista de ids para a função do banco com a organização da sessão e audita", async () => {
    usar({ "rpc.fn_imobiliario_ordenar_campos": { data: 2, error: null } });
    const { PUT } = await import("./ordem/route");

    const r = await PUT(pedido("/api/v1/imoveis/campos/ordem", "PUT", { ids: [OUTRO, CAMPO] }));

    expect(r.status).toBe(200);
    expect(banco.rpcs).toEqual([["fn_imobiliario_ordenar_campos", { p_org: ORG, p_ids: [OUTRO, CAMPO] }]]);
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "imovel.campos_reordered" }));
  });

  it("id que não é uuid: 422 sem ir ao banco", async () => {
    const { PUT } = await import("./ordem/route");

    const r = await PUT(pedido("/api/v1/imoveis/campos/ordem", "PUT", { ids: ["abc"] }));

    expect(r.status).toBe(422);
    expect(banco.rpcs).toHaveLength(0);
  });
});
