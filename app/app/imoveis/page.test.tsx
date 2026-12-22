/**
 * A TELA DE IMÓVEIS (M01 a porta, M02 a lista).
 *
 * Sem o módulo `imobiliario` instalado a tela não existe (404). Instalado:
 * a imobiliária sem imóveis vê o estado vazio; com imóveis, a lista com a capa
 * e os filtros da URL. O botão de cadastrar segue o BANCO
 * (`fn_imobiliario_pode_cadastrar`), não o papel; o interruptor da permissão
 * do corretor só aparece para o gestor.
 *
 * A medida em 360 px e no computador é pela tela, com o navegador
 * (evidence/m02-imoveis-com-fotos/).
 */
import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  resolveActiveOrg: vi.fn(),
  moduloLigado: vi.fn(),
  cadastroLiberado: vi.fn(),
  lerImoveis: vi.fn(),
  assinarFotos: vi.fn(),
  listSelectableChannels: vi.fn(),
  push: vi.fn(),
  config: { corretor_cadastra: true } as Record<string, unknown>,
}));

vi.mock("@/lib/channels/selectable", () => ({ listSelectableChannels: mocks.listSelectableChannels }));
const numero = (id: string, display_name: string, aceitaMensagemLivre = true) => ({
  id,
  display_name,
  phone_number: null,
  aceitaMensagemLivre,
});

vi.mock("@/lib/auth/server", () => ({
  requireAuth: mocks.requireAuth,
  resolveActiveOrg: mocks.resolveActiveOrg,
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.moduloLigado }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: mocks.config, error: null }),
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/imoveis/servidor", () => ({
  cadastroLiberado: mocks.cadastroLiberado,
  lerImoveis: mocks.lerImoveis,
  assinarFotos: mocks.assinarFotos,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
  useRouter: () => ({ push: mocks.push, refresh: vi.fn() }),
}));

import ImoveisPage from "./page";

const ORG = "1a000000-0000-4000-8000-0000000000a1";
const CAPA = `${ORG}/i1/capa.jpg`;

function imovel(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    codigo: `IMV-${id}`,
    nome: `Casa ${id}`,
    descricao: null,
    preco_cents: 45_000_000,
    moeda: "BRL",
    fotos: [] as string[],
    finalidade: "venda",
    tipo: "casa",
    cidade: "Gravataí",
    bairro: "Centro",
    condominio_cents: null,
    quartos: 3,
    suites: 1,
    vagas: 2,
    area_m2: 140,
    link: null,
    status: "disponivel",
    updated_at: "2026-12-15T10:00:00Z",
    ...extra,
  };
}

function comPapel(role: "admin" | "manager" | "agent" | "viewer", liberado: boolean) {
  mocks.requireAuth.mockResolvedValue({
    id: "u1",
    idioma: "pt-BR",
    is_platform_admin: false,
    support: null,
  });
  mocks.resolveActiveOrg.mockResolvedValue({ orgId: ORG, role });
  mocks.cadastroLiberado.mockResolvedValue(liberado);
}

const comBusca = (q: Record<string, string>) => ({ searchParams: Promise.resolve(q) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.moduloLigado.mockResolvedValue(true);
  mocks.lerImoveis.mockResolvedValue({ ok: true, imoveis: [] });
  mocks.assinarFotos.mockResolvedValue({});
  mocks.listSelectableChannels.mockResolvedValue([]);
  mocks.config = { corretor_cadastra: true };
});

describe("tela de Imóveis", () => {
  it("sem o módulo imobiliário instalado, a tela não existe (404)", async () => {
    comPapel("manager", true);
    mocks.moduloLigado.mockResolvedValue(false);

    await expect(ImoveisPage(comBusca({}))).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.moduloLigado).toHaveBeenCalledWith(expect.anything(), "imobiliario");
  });

  it("o gestor sem imóveis vê o estado vazio com a chamada para cadastrar o primeiro", async () => {
    comPapel("manager", true);
    render(await ImoveisPage(comBusca({})));

    expect(screen.getByRole("heading", { level: 1, name: "Imóveis" })).toBeTruthy();
    expect(screen.getByText("Nenhum imóvel cadastrado ainda")).toBeTruthy();
    const cta = screen.getByRole("link", { name: "Cadastrar o primeiro imóvel" });
    expect(cta.getAttribute("href")).toBe("/app/imoveis/novo");
  });

  it("o corretor sem a permissão: sem botão de cadastrar e sem o interruptor", async () => {
    comPapel("agent", false);
    mocks.lerImoveis.mockResolvedValue({ ok: true, imoveis: [imovel("i1")] });
    render(await ImoveisPage(comBusca({})));

    expect(screen.queryByRole("link", { name: "Cadastrar imóvel" })).toBeNull();
    expect(screen.queryByText("Corretores podem cadastrar imóveis")).toBeNull();
  });

  it("M03: a porta 'Campos' é só do gestor — nem o corretor liberado a vê", async () => {
    comPapel("manager", true);
    render(await ImoveisPage(comBusca({})));
    expect(screen.getByRole("link", { name: "Campos" }).getAttribute("href")).toBe(
      "/app/imoveis/campos",
    );

    comPapel("agent", true);
    mocks.lerImoveis.mockResolvedValue({ ok: true, imoveis: [imovel("i1")] });
    document.body.innerHTML = "";
    render(await ImoveisPage(comBusca({})));
    expect(screen.queryByRole("link", { name: "Campos" })).toBeNull();
  });

  it("M04: a porta 'Planilha' é só do gestor — e aparece mesmo sem nenhum imóvel cadastrado", async () => {
    comPapel("manager", true);
    render(await ImoveisPage(comBusca({})));
    expect(screen.getByRole("link", { name: "Planilha" }).getAttribute("href")).toBe("/app/imoveis/planilha");

    comPapel("agent", true);
    mocks.lerImoveis.mockResolvedValue({ ok: true, imoveis: [imovel("i1")] });
    document.body.innerHTML = "";
    render(await ImoveisPage(comBusca({})));
    expect(screen.queryByRole("link", { name: "Planilha" })).toBeNull();
  });

  it("o corretor com a permissão ligada vê o botão (o banco é quem diz)", async () => {
    comPapel("agent", true);
    mocks.lerImoveis.mockResolvedValue({ ok: true, imoveis: [imovel("i1")] });
    render(await ImoveisPage(comBusca({})));

    expect(screen.getByRole("link", { name: "Cadastrar imóvel" }).getAttribute("href")).toBe(
      "/app/imoveis/novo",
    );
  });

  it("o gestor vê o interruptor da permissão do corretor, com o valor gravado", async () => {
    comPapel("manager", true);
    render(await ImoveisPage(comBusca({})));

    const chave = screen.getByRole("switch", { name: "Corretores podem cadastrar imóveis" });
    expect(chave.getAttribute("aria-checked")).toBe("true");
  });

  it("M06: com dois números, o gestor escolhe o que envia o resumo — o padrão é o da conversa", async () => {
    comPapel("manager", true);
    mocks.listSelectableChannels.mockResolvedValue([numero("c1", "Clientes"), numero("c2", "Avisos")]);
    render(await ImoveisPage(comBusca({})));

    const seletor = screen.getByRole("combobox", { name: "Número que envia o resumo ao corretor" });
    expect(seletor.textContent).toContain("O mesmo da conversa");
  });

  it("M06: com um número só não há o que escolher, e o corretor nunca vê o seletor", async () => {
    comPapel("manager", true);
    mocks.listSelectableChannels.mockResolvedValue([numero("c1", "Clientes"), numero("c2", "Só modelo", false)]);
    render(await ImoveisPage(comBusca({})));
    expect(screen.queryByText("Número que envia o resumo ao corretor")).toBeNull();

    comPapel("agent", true);
    mocks.listSelectableChannels.mockResolvedValue([numero("c1", "Clientes"), numero("c2", "Avisos")]);
    document.body.innerHTML = "";
    render(await ImoveisPage(comBusca({})));
    expect(screen.queryByText("Número que envia o resumo ao corretor")).toBeNull();
  });

  it("M07: o repasse sem o 'ok' vem desligado de fábrica, e o prazo só aparece quando liga", async () => {
    comPapel("manager", true);
    render(await ImoveisPage(comBusca({})));

    const chave = screen.getByRole("switch", { name: "Repassar o cliente quando o corretor não confirmar" });
    expect(chave.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("spinbutton", { name: "Prazo para o ok, em minutos" })).toBeNull();
  });

  it("M07: ligado, o gestor vê o prazo gravado", async () => {
    comPapel("manager", true);
    mocks.config = { corretor_cadastra: true, repasse_ligado: true, prazo_do_ok_minutos: 30 };
    render(await ImoveisPage(comBusca({})));

    expect(
      screen.getByRole("switch", { name: "Repassar o cliente quando o corretor não confirmar" }).getAttribute("aria-checked"),
    ).toBe("true");
    const prazo = screen.getByRole("spinbutton", { name: "Prazo para o ok, em minutos" }) as HTMLInputElement;
    expect(prazo.value).toBe("30");
  });

  it("M07: o corretor não vê a regra do repasse", async () => {
    comPapel("agent", true);
    mocks.config = { corretor_cadastra: true, repasse_ligado: true, prazo_do_ok_minutos: 30 };
    mocks.lerImoveis.mockResolvedValue({ ok: true, imoveis: [imovel("i1")] });
    render(await ImoveisPage(comBusca({})));

    expect(screen.queryByText("Repassar o cliente quando o corretor não confirmar")).toBeNull();
  });

  it("M08: o aviso de imóvel novo nasce desligado, e ligado mostra o prazo de lead antigo", async () => {
    comPapel("manager", true);
    render(await ImoveisPage(comBusca({})));
    const chave = screen.getByRole("switch", { name: "Avisar leads antigos quando entrar imóvel que combina" });
    expect(chave.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("spinbutton", { name: "Lead antigo depois de quantos dias sem conversa" })).toBeNull();
    cleanup();

    mocks.config = { corretor_cadastra: true, aviso_imovel_novo_ligado: true, aviso_imovel_novo_prazo_dias: 45 };
    render(await ImoveisPage(comBusca({})));
    const prazo = screen.getByRole("spinbutton", { name: "Lead antigo depois de quantos dias sem conversa" }) as HTMLInputElement;
    expect(prazo.value).toBe("45");
  });

  it("M08: o corretor não vê o aviso de imóvel novo", async () => {
    comPapel("agent", true);
    mocks.config = { corretor_cadastra: true, aviso_imovel_novo_ligado: true };
    mocks.lerImoveis.mockResolvedValue({ ok: true, imoveis: [imovel("i1")] });
    render(await ImoveisPage(comBusca({})));

    expect(screen.queryByText("Avisar leads antigos quando entrar imóvel que combina")).toBeNull();
  });

  it("a lista mostra a primeira foto como capa e o preço em reais", async () => {
    comPapel("manager", true);
    mocks.lerImoveis.mockResolvedValue({
      ok: true,
      imoveis: [imovel("i1", { fotos: [CAPA, `${ORG}/i1/b.jpg`] })],
    });
    mocks.assinarFotos.mockResolvedValue({ [CAPA]: "https://storage/capa-assinada" });
    render(await ImoveisPage(comBusca({})));

    expect(screen.getByTestId("capa-do-imovel").getAttribute("src")).toBe(
      "https://storage/capa-assinada",
    );
    expect(screen.getByText(/R\$\s?450\.000,00/)).toBeTruthy();
  });

  it("o filtro 'disponíveis' tira o vendido da lista", async () => {
    comPapel("manager", true);
    mocks.lerImoveis.mockResolvedValue({
      ok: true,
      imoveis: [imovel("i1"), imovel("i2", { nome: "Apto vendido", status: "vendido" })],
    });
    render(await ImoveisPage(comBusca({ status: "disponivel" })));

    expect(screen.getAllByTestId("imovel-da-lista")).toHaveLength(1);
    expect(screen.queryByText("Apto vendido")).toBeNull();
    expect(screen.getByText("1 de 2 imóveis")).toBeTruthy();
  });

  it("filtro sem resultado: diz isso e oferece ver todos", async () => {
    comPapel("manager", true);
    mocks.lerImoveis.mockResolvedValue({ ok: true, imoveis: [imovel("i1")] });
    render(await ImoveisPage(comBusca({ cidade: "Canoas" })));

    expect(screen.getByText("Nenhum imóvel com esses filtros")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ver todos" }).getAttribute("href")).toBe(
      "/app/imoveis",
    );
  });
});
