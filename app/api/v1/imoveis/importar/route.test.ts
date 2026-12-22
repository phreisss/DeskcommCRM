// @vitest-environment node
//
// Multipart real (File/FormData) precisa do realm do Node: o do jsdom corrompe
// o corpo no parser do NextRequest (mesmo achado de
// app/api/v1/products/import/route.test.ts).
/**
 * A ROTA DA PLANILHA DE IMÓVEIS (ticket M04) — o contrato, com o banco de mentira.
 *
 * O que a importação faz no banco (criar, atualizar sem duplicar, campos
 * personalizados, linhas com erro, registro, isolamento) é provado em
 * `tests/invariants/imobiliario-importacao.test.ts`. Aqui: só o gestor entra;
 * ator e organização vêm da SESSÃO, nunca do formulário; a importação é
 * auditada; e a planilha baixada sai como arquivo.
 */
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Suporte from "@/lib/impersonate/support";
import type * as Servidor from "@/lib/imoveis/servidor";
import { pedidoComTamanho } from "@/tests/helpers/pedido-com-tamanho";

const m = vi.hoisted(() => ({
  requireRole: vi.fn(),
  moduloLigado: vi.fn(),
  audit: vi.fn(async () => undefined),
  importar: vi.fn(),
  lerImoveis: vi.fn(),
  lerCampos: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.requireRole }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: m.moduloLigado }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/imoveis/importacao", () => ({ importarPlanilhaDeImoveis: m.importar }));
vi.mock("@/lib/imoveis/servidor", async (importOriginal) => ({
  ...(await importOriginal<typeof Servidor>()),
  lerImoveis: m.lerImoveis,
  lerCampos: m.lerCampos,
}));
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...(await importOriginal<typeof Suporte>()),
  requireSupportWrite: vi.fn(async () => null),
}));

import { GET, POST } from "./route";

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";

function comPapel(role: "admin" | "manager" | "agent" | "viewer") {
  m.requireRole.mockImplementation(async (minimo: string) => {
    const rank = { viewer: 1, agent: 2, manager: 3, admin: 4 } as const;
    if (rank[role] < rank[minimo as keyof typeof rank]) {
      return { ok: false, response: new Response(null, { status: 403 }) };
    }
    return { ok: true, user: { id: USER, idioma: "pt-BR" }, org: { orgId: ORG, role } };
  });
}

function envio(arquivo: File | null, extra: Record<string, string> = {}): Promise<NextRequest> {
  const form = new FormData();
  if (arquivo) form.set("file", arquivo);
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return pedidoComTamanho("http://localhost/api/v1/imoveis/importar", { method: "POST", body: form });
}

const PLANILHA = new File(["Código;Título\nGRV-01;Casa"], "imoveis.csv", { type: "text/csv" });

beforeEach(() => {
  vi.clearAllMocks();
  m.moduloLigado.mockResolvedValue(true);
});

describe("POST /api/v1/imoveis/importar", () => {
  it("o corretor não importa: 403, e nada chega à importação", async () => {
    comPapel("agent");

    const res = await POST(await envio(PLANILHA));

    expect(res.status).toBe(403);
    expect(m.importar).not.toHaveBeenCalled();
  });

  it("o gestor importa com a organização e o ator da SESSÃO, e a importação é auditada", async () => {
    comPapel("manager");
    const resultado = {
      importacao_id: "55555555-5555-4555-8555-555555555555",
      total_linhas: 3,
      criados: 2,
      atualizados: 0,
      erros: [{ linha: 4, motivo: "sem cidade" }],
      colunas_ignoradas: [],
    };
    m.importar.mockResolvedValue({ ok: true, resultado });

    const res = await POST(await envio(PLANILHA, { organization_id: OUTRA_ORG, user_id: OUTRA_ORG }));

    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual(resultado);
    expect(m.importar).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ orgId: ORG, userId: USER, nomeDoArquivo: "imoveis.csv" }),
    );
    expect(m.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG,
        actorUserId: USER,
        action: "imovel.imported",
        resourceId: resultado.importacao_id,
        metadata: { total_linhas: 3, criados: 2, atualizados: 0, erros: 1 },
      }),
    );
  });

  it("sem arquivo é 422 com a frase da tela, e o arquivo recusado volta com a mensagem da leitura", async () => {
    comPapel("manager");

    const semArquivo = await POST(await envio(null));
    expect(semArquivo.status).toBe(422);
    expect((await semArquivo.json()).error.message).toBe("Escolha a planilha (.csv ou .xlsx) para enviar.");

    m.importar.mockResolvedValue({
      ok: false,
      status: 422,
      codigo: "validation_failed",
      mensagem: "A planilha precisa de uma coluna Código. Encontrei: Título.",
    });
    const recusado = await POST(await envio(PLANILHA));
    expect(recusado.status).toBe(422);
    expect((await recusado.json()).error.message).toBe("A planilha precisa de uma coluna Código. Encontrei: Título.");
    expect(m.audit).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/imoveis/importar", () => {
  it("o gestor baixa a planilha dos imóveis de hoje, como arquivo", async () => {
    comPapel("manager");
    m.lerImoveis.mockResolvedValue({ ok: true, imoveis: [] });
    m.lerCampos.mockResolvedValue({ ok: true, campos: [] });

    const res = await GET();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="imoveis.csv"');
    expect((await res.text()).replace("\ufeff", "").split("\r\n")[0]).toMatch(/^Código;Título;Finalidade;Tipo;Cidade/);
    expect(m.lerImoveis).toHaveBeenCalledWith(expect.anything(), ORG);
  });

  it("o corretor não baixa: 403", async () => {
    comPapel("agent");

    expect((await GET()).status).toBe(403);
    expect(m.lerImoveis).not.toHaveBeenCalled();
  });
});
