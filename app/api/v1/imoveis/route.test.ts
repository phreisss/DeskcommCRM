/**
 * A API DE IMÓVEIS (ticket M02) — o contrato das rotas, com o banco de mentira.
 *
 * O que o banco decide (permissão do ator, item + detalhe na mesma transação,
 * `ativo` pelo status) é provado em `tests/invariants/imobiliario-imoveis.test.ts`.
 * Aqui: a rota tira ator e organização da SESSÃO, nunca do corpo; recusa o
 * corpo inválido com a mensagem de cada campo; traduz a recusa do banco; filtra
 * a lista; e audita só o que mudou.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  requireRole: vi.fn(),
  moduloLigado: vi.fn(),
  audit: vi.fn(async () => undefined),
  rpc: vi.fn(),
  sessao: null as unknown,
  admin: null as unknown,
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.requireRole }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: m.moduloLigado }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => m.sessao) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => m.admin) }));
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: vi.fn(async () => null),
}));

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const IMOVEL = "44444444-4444-4444-8444-444444444444";

const CADASTRO = {
  nome: "Casa com pátio no Centro",
  preco_cents: 45_000_000,
  finalidade: "venda",
  tipo: "casa",
  cidade: "Gravataí",
  bairro: "Centro",
  condominio_cents: 0,
  quartos: 3,
  suites: 1,
  vagas: 2,
  area_m2: 140,
  link: "https://exemplo.com/casa",
  descricao: "Casa térrea.",
};

function linha(id: string, extra: Record<string, unknown> = {}) {
  return {
    product_id: id,
    finalidade: "venda",
    tipo: "casa",
    cidade: "Gravataí",
    bairro: "Centro",
    condominio_cents: null,
    quartos: 3,
    suites: 1,
    vagas: 2,
    area_m2: "140.00",
    link: null,
    status: "disponivel",
    updated_at: "2026-12-15T10:00:00Z",
    catalog_products: {
      codigo: "IMV-1",
      nome: "Casa",
      descricao: null,
      preco_cents: 45_000_000,
      moeda: "BRL",
      fotos: [],
    },
    ...extra,
  };
}

/** Construtor de consulta que grava os `.eq()` e devolve `linhas`. */
function sessaoCom(linhas: unknown[], eqs: Array<[string, unknown]> = []) {
  const construtor: Record<string, unknown> = {};
  construtor.select = () => construtor;
  construtor.eq = (c: string, v: unknown) => {
    eqs.push([c, v]);
    return construtor;
  };
  construtor.order = () => construtor;
  construtor.limit = async () => ({ data: linhas, error: null });
  return { from: () => construtor };
}

function comPapel(role: "admin" | "manager" | "agent" | "viewer") {
  m.requireRole.mockImplementation(async (minimo: string) => {
    const rank = { viewer: 1, agent: 2, manager: 3, admin: 4 } as const;
    if (rank[role] < rank[minimo as keyof typeof rank]) {
      return { ok: false, response: new Response(null, { status: 403 }) };
    }
    return { ok: true, user: { id: USER, idioma: "pt-BR" }, org: { orgId: ORG, role } };
  });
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

beforeEach(() => {
  vi.clearAllMocks();
  m.moduloLigado.mockResolvedValue(true);
  m.rpc.mockResolvedValue({ data: IMOVEL, error: null });
  m.admin = { rpc: m.rpc };
  m.sessao = sessaoCom([linha(IMOVEL)]);
  comPapel("manager");
});

describe("POST /api/v1/imoveis — cadastrar", () => {
  it("sem o módulo instalado, a rota não existe (404) e nada é gravado", async () => {
    m.moduloLigado.mockResolvedValue(false);
    const { POST } = await import("./route");

    const r = await POST(pedido("/api/v1/imoveis", "POST", CADASTRO));

    expect(r.status).toBe(404);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("campos obrigatórios vazios: 422 com a mensagem de cada campo, sem ir ao banco", async () => {
    const { POST } = await import("./route");

    const r = await POST(pedido("/api/v1/imoveis", "POST", { nome: " ", cidade: "" }));
    const corpo = await r.json();

    expect(r.status).toBe(422);
    expect(corpo.error.details).toMatchObject({
      nome: "Informe o título do imóvel.",
      cidade: "Informe a cidade.",
      preco_cents: "Informe o preço.",
      finalidade: "Escolha se é venda, aluguel ou os dois.",
      tipo: "Escolha o tipo do imóvel.",
    });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  /**
   * ⚠️ SABOTAGEM. `organization_id` e ator vêm da sessão. Um corpo que tenta
   * escolher a organização não decide nada (CLAUDE.md, multi-tenancy).
   */
  it("grava pela função do banco com o ator e a organização da SESSÃO, nunca do corpo", async () => {
    const { POST } = await import("./route");

    const r = await POST(
      pedido("/api/v1/imoveis", "POST", {
        ...CADASTRO,
        organization_id: OUTRA_ORG,
        ator: OUTRA_ORG,
      }),
    );

    expect(r.status).toBe(201);
    expect(m.rpc).toHaveBeenCalledWith("fn_imobiliario_salvar", {
      p_ator: USER,
      p_org: ORG,
      p_id: null,
      p_item: {
        codigo: null,
        nome: CADASTRO.nome,
        descricao: CADASTRO.descricao,
        preco_cents: 45_000_000,
      },
      p_detalhe: expect.objectContaining({
        cidade: "Gravataí",
        condominio_cents: 0,
        status: "disponivel",
      }),
    });
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "imovel.created",
        organizationId: ORG,
        actorUserId: USER,
        resourceId: IMOVEL,
      }),
    );
  });

  it("o corretor passa pela rota, e quem recusa é o banco: 42501 vira 403 sem auditoria", async () => {
    comPapel("agent");
    m.rpc.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "imobiliario_sem_permissao" },
    });
    const { POST } = await import("./route");

    const r = await POST(pedido("/api/v1/imoveis", "POST", CADASTRO));

    expect(r.status).toBe(403);
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("o visualizador nem chega ao banco", async () => {
    comPapel("viewer");
    const { POST } = await import("./route");

    const r = await POST(pedido("/api/v1/imoveis", "POST", CADASTRO));

    expect(r.status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("M03: os valores dos campos personalizados seguem para o banco dentro do detalhe", async () => {
    const { POST } = await import("./route");
    const campos = { [IMOVEL]: true, "77777777-7777-4777-8777-777777777777": 12 };

    const r = await POST(pedido("/api/v1/imoveis", "POST", { ...CADASTRO, campos }));

    expect(r.status).toBe(201);
    expect(m.rpc).toHaveBeenCalledWith(
      "fn_imobiliario_salvar",
      expect.objectContaining({ p_detalhe: expect.objectContaining({ campos }) }),
    );
  });

  it("M03: sem `campos` no corpo, o detalhe vai sem a chave (o banco mantém os valores)", async () => {
    const { POST } = await import("./route");

    await POST(pedido("/api/v1/imoveis", "POST", CADASTRO));

    const args = m.rpc.mock.calls[0]![1] as { p_detalhe: Record<string, unknown> };
    expect(args.p_detalhe).not.toHaveProperty("campos");
  });

  it("M03: campo apagado enquanto a pessoa editava — o banco diz 22023 e a rota responde 422", async () => {
    m.rpc.mockResolvedValue({
      data: null,
      error: { code: "22023", message: "imovel_campo_nao_encontrado" },
    });
    const { POST } = await import("./route");

    const r = await POST(pedido("/api/v1/imoveis", "POST", { ...CADASTRO, campos: { x: 1 } }));

    expect(r.status).toBe(422);
    expect((await r.json()).error.message).toMatch(/Recarregue a página/);
  });

  it("código repetido: 409 nomeando o campo", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { code: "23505", message: "duplicate" } });
    const { POST } = await import("./route");

    const r = await POST(pedido("/api/v1/imoveis", "POST", { ...CADASTRO, codigo: "AP-1" }));

    expect(r.status).toBe(409);
    expect((await r.json()).error.details).toHaveProperty("codigo");
  });
});

describe("GET /api/v1/imoveis — a lista com filtros", () => {
  it("lê só a organização ativa e aplica cidade, finalidade, faixa de preço, quartos e status", async () => {
    const eqs: Array<[string, unknown]> = [];
    m.sessao = sessaoCom(
      [
        linha("a", { cidade: "Gravataí", quartos: 3 }),
        linha("b", { cidade: "Canoas", quartos: 3 }),
        linha("c", { cidade: "gravatai", quartos: 1 }),
        linha("d", { cidade: "Gravataí", quartos: 4, status: "vendido" }),
        linha("e", { cidade: "Gravataí", quartos: 4, finalidade: "aluguel" }),
        linha("f", {
          cidade: "Gravataí",
          quartos: 4,
          catalog_products: {
            codigo: "X",
            nome: "Cara",
            descricao: null,
            preco_cents: 99_000_000,
            moeda: "BRL",
            fotos: [],
          },
        }),
      ],
      eqs,
    );
    const { GET } = await import("./route");

    const r = await GET(
      pedido(
        "/api/v1/imoveis?cidade=gravatai&finalidade=venda&preco_min_cents=100000&preco_max_cents=50000000&quartos_min=2&status=disponivel",
        "GET",
      ),
    );
    const corpo = await r.json();

    expect(r.status).toBe(200);
    expect(corpo.data.map((i: { id: string }) => i.id)).toEqual(["a"]);
    expect(corpo.data[0]).toMatchObject({
      preco_cents: 45_000_000,
      area_m2: 140,
      cidade: "Gravataí",
    });
    expect(eqs).toContainEqual(["organization_id", ORG]);
  });
});

describe("PUT /api/v1/imoveis/:id — editar", () => {
  it("chama a mesma função com o id do caminho e audita a edição", async () => {
    const { PUT } = await import("./[id]/route");

    const r = await PUT(pedido(`/api/v1/imoveis/${IMOVEL}`, "PUT", CADASTRO), params(IMOVEL));

    expect(r.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith(
      "fn_imobiliario_salvar",
      expect.objectContaining({ p_id: IMOVEL, p_org: ORG, p_ator: USER }),
    );
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "imovel.updated", resourceId: IMOVEL }),
    );
  });

  it("imóvel de outra imobiliária (ou que não é imóvel): o banco diz P0002 e a rota responde 404", async () => {
    m.rpc.mockResolvedValue({
      data: null,
      error: { code: "P0002", message: "imovel_nao_encontrado" },
    });
    const { PUT } = await import("./[id]/route");

    const r = await PUT(pedido(`/api/v1/imoveis/${IMOVEL}`, "PUT", CADASTRO), params(IMOVEL));

    expect(r.status).toBe(404);
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("id que não é uuid: 404 sem ir ao banco", async () => {
    const { PUT } = await import("./[id]/route");

    const r = await PUT(pedido("/api/v1/imoveis/abc", "PUT", CADASTRO), params("abc"));

    expect(r.status).toBe(404);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/v1/imoveis/:id/status", () => {
  it("vendido: troca pela função do banco (que tira o `ativo`) e audita o status novo", async () => {
    m.rpc.mockResolvedValue({ data: null, error: null });
    const { PATCH } = await import("./[id]/status/route");

    const r = await PATCH(
      pedido(`/api/v1/imoveis/${IMOVEL}/status`, "PATCH", { status: "vendido" }),
      params(IMOVEL),
    );

    expect(r.status).toBe(200);
    expect(m.rpc).toHaveBeenCalledWith("fn_imobiliario_mudar_status", {
      p_ator: USER,
      p_org: ORG,
      p_id: IMOVEL,
      p_status: "vendido",
    });
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "imovel.status_changed", metadata: { status: "vendido" } }),
    );
  });

  it("status fora do vocabulário: 422", async () => {
    const { PATCH } = await import("./[id]/status/route");

    const r = await PATCH(
      pedido(`/api/v1/imoveis/${IMOVEL}/status`, "PATCH", { status: "doado" }),
      params(IMOVEL),
    );

    expect(r.status).toBe(422);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("PUT /api/v1/imoveis/configuracao — corretor pode cadastrar", () => {
  it("só o gestor muda: o corretor recebe 403", async () => {
    comPapel("agent");
    const { PUT } = await import("./configuracao/route");

    const r = await PUT(pedido("/api/v1/imoveis/configuracao", "PUT", { corretor_cadastra: true }));

    expect(r.status).toBe(403);
    expect(m.requireRole).toHaveBeenCalledWith("manager", expect.anything());
  });

  it("o gestor liga: grava a linha da organização da sessão e audita", async () => {
    const gravado: unknown[] = [];
    m.sessao = {
      from: () => ({
        upsert: (valor: unknown) => {
          gravado.push(valor);
          return {
            select: () => ({
              single: async () => ({ data: { corretor_cadastra: true }, error: null }),
            }),
          };
        },
      }),
    };
    const { PUT } = await import("./configuracao/route");

    const r = await PUT(
      pedido("/api/v1/imoveis/configuracao", "PUT", {
        corretor_cadastra: true,
        organization_id: OUTRA_ORG,
      }),
    );

    expect(r.status).toBe(200);
    expect(gravado[0]).toMatchObject({ organization_id: ORG, corretor_cadastra: true });
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "imobiliario.configuracao_updated",
        metadata: { corretor_cadastra: true },
      }),
    );
  });
});

describe("PUT /api/v1/imoveis/configuracao — número que envia o resumo ao corretor (M06)", () => {
  const CANAL = "33333333-3333-4333-8333-333333333333";

  function gravandoEm(gravado: unknown[], resposta: { data: unknown; error: unknown }) {
    m.sessao = {
      from: () => ({
        upsert: (valor: unknown) => {
          gravado.push(valor);
          return { select: () => ({ single: async () => resposta }) };
        },
      }),
    };
  }

  it("o gestor escolhe o segundo número: grava só esse campo, sem mexer na permissão do corretor", async () => {
    const gravado: Array<Record<string, unknown>> = [];
    gravandoEm(gravado, { data: { corretor_cadastra: false, canal_do_resumo_id: CANAL }, error: null });
    const { PUT } = await import("./configuracao/route");

    const r = await PUT(pedido("/api/v1/imoveis/configuracao", "PUT", { canal_do_resumo_id: CANAL }));

    expect(r.status).toBe(200);
    expect(gravado[0]).toMatchObject({ organization_id: ORG, canal_do_resumo_id: CANAL });
    expect(gravado[0]).not.toHaveProperty("corretor_cadastra");
  });

  it("null volta ao padrão: o resumo sai pelo mesmo número da conversa", async () => {
    const gravado: Array<Record<string, unknown>> = [];
    gravandoEm(gravado, { data: { corretor_cadastra: false, canal_do_resumo_id: null }, error: null });
    const { PUT } = await import("./configuracao/route");

    const r = await PUT(pedido("/api/v1/imoveis/configuracao", "PUT", { canal_do_resumo_id: null }));

    expect(r.status).toBe(200);
    expect(gravado[0]).toMatchObject({ canal_do_resumo_id: null });
  });

  it("número de outra organização: o banco recusa e a rota responde 422 com o motivo", async () => {
    gravandoEm([], { data: null, error: { code: "23514", message: "imobiliario_numero_do_resumo_de_outra_organizacao" } });
    const { PUT } = await import("./configuracao/route");

    const r = await PUT(pedido("/api/v1/imoveis/configuracao", "PUT", { canal_do_resumo_id: CANAL }));

    expect(r.status).toBe(422);
  });

  it("corpo sem nenhum dos dois campos é recusado", async () => {
    gravandoEm([], { data: null, error: null });
    const { PUT } = await import("./configuracao/route");

    const r = await PUT(pedido("/api/v1/imoveis/configuracao", "PUT", {}));

    expect(r.status).toBe(422);
  });

  it("M07: o gestor liga o repasse e muda o prazo, sem mexer no resto", async () => {
    const gravado: Array<Record<string, unknown>> = [];
    gravandoEm(gravado, { data: { repasse_ligado: true, prazo_do_ok_minutos: 30 }, error: null });
    const { PUT } = await import("./configuracao/route");

    const r = await PUT(pedido("/api/v1/imoveis/configuracao", "PUT", { repasse_ligado: true, prazo_do_ok_minutos: 30 }));

    expect(r.status).toBe(200);
    expect(gravado[0]).toMatchObject({ organization_id: ORG, repasse_ligado: true, prazo_do_ok_minutos: 30 });
    expect(gravado[0]).not.toHaveProperty("corretor_cadastra");
    expect(gravado[0]).not.toHaveProperty("canal_do_resumo_id");
  });

  it.each([4, 241, 15.5])("M07: prazo de %s minutos é recusado (de 5 a 240, inteiro)", async (prazo) => {
    const gravado: unknown[] = [];
    gravandoEm(gravado, { data: null, error: null });
    const { PUT } = await import("./configuracao/route");

    const r = await PUT(pedido("/api/v1/imoveis/configuracao", "PUT", { prazo_do_ok_minutos: prazo }));

    expect(r.status).toBe(422);
    expect(gravado).toEqual([]);
  });

  it("M08: o gestor liga o aviso de imóvel novo e muda o prazo de lead antigo, sem mexer no resto", async () => {
    const gravado: Array<Record<string, unknown>> = [];
    gravandoEm(gravado, { data: { aviso_imovel_novo_ligado: true, aviso_imovel_novo_prazo_dias: 45 }, error: null });
    const { PUT } = await import("./configuracao/route");

    const r = await PUT(
      pedido("/api/v1/imoveis/configuracao", "PUT", { aviso_imovel_novo_ligado: true, aviso_imovel_novo_prazo_dias: 45 }),
    );

    expect(r.status).toBe(200);
    expect(gravado[0]).toMatchObject({ organization_id: ORG, aviso_imovel_novo_ligado: true, aviso_imovel_novo_prazo_dias: 45 });
    expect(gravado[0]).not.toHaveProperty("repasse_ligado");
  });

  it.each([6, 366, 30.5])("M08: prazo de %s dias é recusado (de 7 a 365, inteiro)", async (dias) => {
    const gravado: unknown[] = [];
    gravandoEm(gravado, { data: null, error: null });
    const { PUT } = await import("./configuracao/route");

    const r = await PUT(pedido("/api/v1/imoveis/configuracao", "PUT", { aviso_imovel_novo_prazo_dias: dias }));

    expect(r.status).toBe(422);
    expect(gravado).toEqual([]);
  });
});
