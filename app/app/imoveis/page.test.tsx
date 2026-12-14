/**
 * A TELA DE IMÓVEIS (M01) — o portão do módulo e o estado vazio.
 *
 * Sem o módulo `imobiliario` instalado a tela não existe (404), como as telas
 * irmãs de módulo. Instalado, a imobiliária sem imóveis vê o estado vazio: o
 * gestor com a chamada para cadastrar o primeiro imóvel; o corretor, que não
 * cadastra (RLS de `imoveis_detalhes`: escrita de manager para cima), vê onde os
 * imóveis vão aparecer, sem botão que daria em recusa.
 *
 * A medida em 360 px e no computador é pela tela, com o navegador
 * (evidence/m01-modulo-imobiliario/).
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  resolveActiveOrg: vi.fn(),
  moduloLigado: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: mocks.requireAuth,
  resolveActiveOrg: mocks.resolveActiveOrg,
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.moduloLigado }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

import ImoveisPage from "./page";

const ORG = "1a000000-0000-4000-8000-0000000000a1";

function comPapel(role: "admin" | "manager" | "agent" | "viewer") {
  mocks.requireAuth.mockResolvedValue({ idioma: "pt-BR", is_platform_admin: false, support: null });
  mocks.resolveActiveOrg.mockResolvedValue({ orgId: ORG, role });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.moduloLigado.mockResolvedValue(true);
});

describe("tela de Imóveis", () => {
  it("sem o módulo imobiliário instalado, a tela não existe (404)", async () => {
    comPapel("manager");
    mocks.moduloLigado.mockResolvedValue(false);

    await expect(ImoveisPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.moduloLigado).toHaveBeenCalledWith(expect.anything(), "imobiliario");
  });

  it("o gestor sem imóveis vê o estado vazio com a chamada para cadastrar o primeiro", async () => {
    comPapel("manager");
    render(await ImoveisPage());

    expect(screen.getByRole("heading", { level: 1, name: "Imóveis" })).toBeTruthy();
    expect(screen.getByText("Nenhum imóvel cadastrado ainda")).toBeTruthy();
    const cta = screen.getByRole("link", { name: "Cadastrar o primeiro imóvel" });
    expect(cta.getAttribute("href")).toBe("/app/imoveis/novo");
  });

  it("o corretor sem imóveis vê onde eles vão aparecer, sem botão de cadastrar", async () => {
    comPapel("agent");
    render(await ImoveisPage());

    expect(screen.getByText("Nenhum imóvel cadastrado ainda")).toBeTruthy();
    expect(screen.getByText(/Quando o gestor cadastrar os imóveis/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Cadastrar o primeiro imóvel" })).toBeNull();
  });
});
