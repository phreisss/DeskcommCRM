/**
 * A TELA DA PLANILHA DE IMÓVEIS (ticket M04).
 *
 * Só o gestor entra (o corretor volta para a lista; a rota também recusa —
 * `app/api/v1/imoveis/importar/route.test.ts`). O gestor baixa a planilha com
 * os imóveis de hoje, envia a editada e lê o resultado NA TELA (criados,
 * atualizados, cada linha recusada com o motivo, as colunas que não usei), e
 * vê as últimas importações: quando, quem e o resultado.
 *
 * O que a importação faz no banco é provado em
 * `tests/invariants/imobiliario-importacao.test.ts`.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  resolveActiveOrg: vi.fn(),
  moduloLigado: vi.fn(),
  lerUltimasImportacoes: vi.fn(),
  refresh: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: mocks.requireAuth,
  resolveActiveOrg: mocks.resolveActiveOrg,
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.moduloLigado }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/imoveis/importacao", () => ({ lerUltimasImportacoes: mocks.lerUltimasImportacoes }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
  useRouter: () => ({ push: vi.fn(), refresh: mocks.refresh }),
}));

import PlanilhaPage from "./page";

const ORG = "1a000000-0000-4000-8000-0000000000a1";

const IMPORTACAO = {
  id: "i1",
  arquivo: "imoveis-dezembro.xlsx",
  enviado_por: "Marina Souza",
  total_linhas: 12,
  criados: 9,
  atualizados: 2,
  com_erro: 1,
  created_at: "2026-12-20T14:05:00Z",
};

function comPapel(role: string) {
  mocks.resolveActiveOrg.mockResolvedValue({ orgId: ORG, role });
}

async function abrir() {
  render(await PlanilhaPage());
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.requireAuth.mockResolvedValue({ id: "u1", idioma: "pt-BR" });
  comPapel("manager");
  mocks.moduloLigado.mockResolvedValue(true);
  mocks.lerUltimasImportacoes.mockResolvedValue({ ok: true, importacoes: [IMPORTACAO] });
});

describe("tela da planilha — quem entra", () => {
  it("sem o módulo instalado, a tela não existe (404)", async () => {
    mocks.moduloLigado.mockResolvedValue(false);
    await expect(PlanilhaPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("o corretor não entra: volta para a lista de imóveis", async () => {
    comPapel("agent");
    await expect(PlanilhaPage()).rejects.toThrow("NEXT_REDIRECT /app/imoveis");
    expect(mocks.lerUltimasImportacoes).not.toHaveBeenCalled();
  });
});

describe("tela da planilha — o que o gestor vê", () => {
  it("baixar a planilha é um download da rota, com os imóveis de hoje", async () => {
    await abrir();

    const baixar = screen.getByRole("link", { name: /Baixar planilha/ });
    expect(baixar.getAttribute("href")).toBe("/api/v1/imoveis/importar");
    expect(baixar.hasAttribute("download")).toBe(true);
  });

  it("as últimas importações mostram quando, quem, o arquivo e o resultado", async () => {
    await abrir();

    const lista = screen.getByRole("table", { name: "Últimas importações" });
    const linha = within(lista).getAllByRole("row")[1]!;
    expect(within(linha).getByText("Marina Souza")).toBeTruthy();
    expect(within(linha).getByText("imoveis-dezembro.xlsx")).toBeTruthy();
    expect(within(linha).getByText("9 novos · 2 atualizados · 1 com erro")).toBeTruthy();
    expect(within(linha).getByText(/20\/12\/2026/)).toBeTruthy();
    expect(mocks.lerUltimasImportacoes).toHaveBeenCalledWith(expect.anything(), expect.anything(), ORG);
  });

  it("sem nenhuma importação, diz isso em vez de uma tabela vazia", async () => {
    mocks.lerUltimasImportacoes.mockResolvedValue({ ok: true, importacoes: [] });
    await abrir();

    expect(screen.queryByRole("table", { name: "Últimas importações" })).toBeNull();
    expect(screen.getByText("Nenhuma planilha enviada ainda.")).toBeTruthy();
  });
});

describe("tela da planilha — enviar", () => {
  it("o resultado fica na tela: os números, cada linha recusada e as colunas que não usei", async () => {
    mocks.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            importacao_id: "i2",
            total_linhas: 4,
            criados: 2,
            atualizados: 1,
            erros: [{ linha: 4, motivo: "sem cidade" }],
            colunas_ignoradas: ["Fotos"],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    await abrir();

    const arquivo = new File(["Código;Título\nGRV-01;Casa"], "imoveis.csv", { type: "text/csv" });
    fireEvent.change(screen.getByLabelText("Planilha para enviar"), { target: { files: [arquivo] } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar planilha" }));

    const resultado = await screen.findByTestId("resultado-da-importacao");
    expect(within(resultado).getByText("2 novos · 1 atualizado · 1 com erro")).toBeTruthy();
    expect(within(resultado).getByText("Linha 4")).toBeTruthy();
    expect(within(resultado).getByText("sem cidade")).toBeTruthy();
    expect(within(resultado).getByText(/Fotos/)).toBeTruthy();
    const [url, init] = mocks.fetch.mock.calls[0]!;
    expect(url).toBe("/api/v1/imoveis/importar");
    expect((init as RequestInit).method).toBe("POST");
    expect(((init as RequestInit).body as FormData).get("file")).toBe(arquivo);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  });

  it("a planilha recusada inteira mostra a frase da rota, na tela", async () => {
    mocks.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: "validation_failed", message: "A planilha precisa de uma coluna Código. Encontrei: Título." },
        }),
        { status: 422, headers: { "content-type": "application/json" } },
      ),
    );
    await abrir();

    const arquivo = new File(["Título\nCasa"], "imoveis.csv", { type: "text/csv" });
    fireEvent.change(screen.getByLabelText("Planilha para enviar"), { target: { files: [arquivo] } });
    fireEvent.click(screen.getByRole("button", { name: "Enviar planilha" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "A planilha precisa de uma coluna Código. Encontrei: Título.",
    );
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("sem arquivo escolhido, o botão de enviar fica desligado", async () => {
    await abrir();

    expect(screen.getByRole("button", { name: "Enviar planilha" })).toHaveProperty("disabled", true);
  });
});
