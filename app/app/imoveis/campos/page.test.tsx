/**
 * A TELA DE CAMPOS DOS IMÓVEIS (ticket M03).
 *
 * Só o gestor entra (o corretor volta para a lista; o banco também recusa —
 * `tests/invariants/imobiliario-campos.test.ts`). Os campos-base aparecem
 * fixos, sem como apagar; os personalizados têm ordem, edição e um apagar que
 * pede confirmação dizendo quantos imóveis perdem o valor. Campo de texto não
 * oferece "usar na busca".
 *
 * A medida em 360 px e no computador é pela tela, com o navegador
 * (evidence/m03-campos-personalizados/).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  resolveActiveOrg: vi.fn(),
  moduloLigado: vi.fn(),
  lerCampos: vi.fn(),
  contarUsoDosCampos: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: mocks.requireAuth,
  resolveActiveOrg: mocks.resolveActiveOrg,
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.moduloLigado }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/imoveis/servidor", () => ({
  lerCampos: mocks.lerCampos,
  contarUsoDosCampos: mocks.contarUsoDosCampos,
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: { post: mocks.post, put: mocks.put, delete: mocks.del },
}));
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

import CamposPage from "./page";

const ORG = "1a000000-0000-4000-8000-0000000000a1";
const PISCINA = {
  id: "c1",
  nome: "Piscina",
  tipo: "sim_nao",
  opcoes: null,
  usar_na_busca: true,
  posicao: 1,
};
const SOL = {
  id: "c2",
  nome: "Posição do sol",
  tipo: "lista",
  opcoes: ["Manhã", "Tarde"],
  usar_na_busca: false,
  posicao: 2,
};

function comPapel(role: string) {
  mocks.resolveActiveOrg.mockResolvedValue({ orgId: ORG, role });
}

async function abrir() {
  render(await CamposPage());
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAuth.mockResolvedValue({ id: "u1", idioma: "pt-BR" });
  comPapel("manager");
  mocks.moduloLigado.mockResolvedValue(true);
  mocks.lerCampos.mockResolvedValue({ ok: true, campos: [PISCINA, SOL] });
  mocks.contarUsoDosCampos.mockResolvedValue({ c1: 4, c2: 0 });
  mocks.post.mockResolvedValue({ data: {} });
  mocks.put.mockResolvedValue({ data: {} });
  mocks.del.mockResolvedValue({ data: {} });
});

describe("tela de campos — quem entra", () => {
  it("sem o módulo instalado, a tela não existe (404)", async () => {
    mocks.moduloLigado.mockResolvedValue(false);
    await expect(CamposPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("o corretor não entra: volta para a lista de imóveis", async () => {
    comPapel("agent");
    await expect(CamposPage()).rejects.toThrow("NEXT_REDIRECT /app/imoveis");
    expect(mocks.lerCampos).not.toHaveBeenCalled();
  });
});

describe("tela de campos — o que o gestor vê", () => {
  it("os campos-base aparecem fixos, sem botão de apagar nem de editar", async () => {
    await abrir();

    const base = screen.getByTestId("campos-base");
    expect(within(base).getByText("Cidade")).toBeTruthy();
    expect(within(base).getByText("Quartos")).toBeTruthy();
    expect(within(base).queryAllByRole("button")).toHaveLength(0);
  });

  it("os personalizados aparecem na ordem, com o tipo, as opções e o selo da busca", async () => {
    await abrir();

    const itens = screen.getAllByTestId("campo-personalizado");
    expect(itens.map((i) => within(i).getByRole("heading").textContent)).toEqual([
      "Piscina",
      "Posição do sol",
    ]);
    expect(within(itens[0]!).getByText("Sim ou não")).toBeTruthy();
    expect(within(itens[0]!).getByText("Na busca")).toBeTruthy();
    expect(within(itens[1]!).getByText("Manhã · Tarde")).toBeTruthy();
    expect(within(itens[1]!).queryByText("Na busca")).toBeNull();
  });

  it("sem campos personalizados, diz para que servem e oferece criar o primeiro", async () => {
    mocks.lerCampos.mockResolvedValue({ ok: true, campos: [] });
    await abrir();

    expect(screen.getByText("Nenhum campo personalizado ainda")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Criar campo" })).toBeTruthy();
  });
});

describe("tela de campos — apagar pede confirmação", () => {
  it("o aviso diz quantos imóveis perdem o valor, e só apaga ao confirmar", async () => {
    await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Apagar o campo Piscina" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText(/4 imóveis/)).toBeTruthy();
    expect(mocks.del).not.toHaveBeenCalled();

    fireEvent.click(within(dialogo).getByRole("button", { name: "Apagar campo" }));
    await waitFor(() => expect(mocks.del).toHaveBeenCalledWith("/api/v1/imoveis/campos/c1"));
  });

  it("cancelar não apaga nada", async () => {
    await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Apagar o campo Posição do sol" }));
    const dialogo = await screen.findByRole("alertdialog");
    expect(within(dialogo).getByText(/Nenhum imóvel tem valor neste campo/)).toBeTruthy();
    fireEvent.click(within(dialogo).getByRole("button", { name: "Cancelar" }));

    expect(mocks.del).not.toHaveBeenCalled();
  });
});

describe("tela de campos — criar", () => {
  async function abrirNovo() {
    await abrir();
    fireEvent.click(screen.getByRole("button", { name: "Novo campo" }));
    return await screen.findByRole("dialog");
  }

  it("campo de texto não oferece 'usar na busca'; os outros tipos oferecem", async () => {
    const dialogo = await abrirNovo();
    const tipo = within(dialogo).getByLabelText("Tipo");

    fireEvent.change(tipo, { target: { value: "texto" } });
    expect(within(dialogo).queryByLabelText("Usar na busca")).toBeNull();

    fireEvent.change(tipo, { target: { value: "numero" } });
    expect(within(dialogo).getByLabelText("Usar na busca")).toBeTruthy();
  });

  it("lista pede as opções, uma por linha, e envia o campo para a API", async () => {
    const dialogo = await abrirNovo();

    fireEvent.change(within(dialogo).getByLabelText("Nome"), { target: { value: "Mobília" } });
    fireEvent.change(within(dialogo).getByLabelText("Tipo"), { target: { value: "lista" } });
    fireEvent.change(within(dialogo).getByLabelText("Opções"), {
      target: { value: "Mobiliado\n\nSemimobiliado\n Vazio " },
    });
    fireEvent.click(within(dialogo).getByLabelText("Usar na busca"));
    fireEvent.click(within(dialogo).getByRole("button", { name: "Criar campo" }));

    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith("/api/v1/imoveis/campos", {
        nome: "Mobília",
        tipo: "lista",
        opcoes: ["Mobiliado", "Semimobiliado", "Vazio"],
        usar_na_busca: true,
      }),
    );
  });

  it("nome de campo-base: a mensagem aparece no campo e nada é enviado", async () => {
    const dialogo = await abrirNovo();

    fireEvent.change(within(dialogo).getByLabelText("Nome"), { target: { value: "Quartos" } });
    fireEvent.change(within(dialogo).getByLabelText("Tipo"), { target: { value: "numero" } });
    fireEvent.click(within(dialogo).getByRole("button", { name: "Criar campo" }));

    expect(await within(dialogo).findByText("Esse nome já é de um campo-base.")).toBeTruthy();
    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe("tela de campos — editar e ordenar", () => {
  it("editar não deixa trocar o tipo", async () => {
    await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Editar o campo Piscina" }));
    const dialogo = await screen.findByRole("dialog");

    expect((within(dialogo).getByLabelText("Tipo") as HTMLSelectElement).disabled).toBe(true);
    expect((within(dialogo).getByLabelText("Nome") as HTMLInputElement).value).toBe("Piscina");
  });

  it("descer o primeiro campo envia a ordem nova", async () => {
    await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Descer o campo Piscina" }));

    await waitFor(() =>
      expect(mocks.put).toHaveBeenCalledWith("/api/v1/imoveis/campos/ordem", { ids: ["c2", "c1"] }),
    );
  });
});
