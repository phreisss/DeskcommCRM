/**
 * O FORMULÁRIO DO IMÓVEL com os campos personalizados (ticket M03).
 *
 * Cada tipo aparece com o controle certo — caixa, número, seleção, texto —, o
 * valor vai para a API dentro de `campos`, e o valor gravado volta igual ao
 * editar. Que o banco guarda e devolve o mesmo valor está em
 * `tests/invariants/imobiliario-campos.test.ts`.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ post: vi.fn(), put: vi.fn(), push: vi.fn() }));

vi.mock("@/lib/api/client", () => ({ apiClient: { post: mocks.post, put: mocks.put } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, refresh: vi.fn() }) }));

import type { CampoPersonalizado } from "@/lib/imoveis/campos";
import { rascunhoDoImovel } from "@/lib/imoveis/rascunho";

import { FormularioDoImovel } from "./_formulario";

const CAMPOS: CampoPersonalizado[] = [
  { id: "c1", nome: "Piscina", tipo: "sim_nao", opcoes: null, usar_na_busca: true, posicao: 1 },
  { id: "c2", nome: "Andar", tipo: "numero", opcoes: null, usar_na_busca: true, posicao: 2 },
  {
    id: "c3",
    nome: "Posição do sol",
    tipo: "lista",
    opcoes: ["Manhã", "Tarde"],
    usar_na_busca: true,
    posicao: 3,
  },
  { id: "c4", nome: "Observação", tipo: "texto", opcoes: null, usar_na_busca: false, posicao: 4 },
];

const GRAVADO = {
  codigo: "IMV-1",
  nome: "Casa com pátio",
  descricao: null,
  preco_cents: 45_000_000,
  condominio_cents: null,
  finalidade: "venda",
  tipo: "casa",
  cidade: "Gravataí",
  bairro: null,
  quartos: 3,
  suites: null,
  vagas: null,
  area_m2: null,
  link: null,
  status: "disponivel",
  campos: { c1: true, c2: 12, c3: "Tarde", c4: "Chave na portaria" },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.post.mockResolvedValue({ data: { id: "novo" } });
  mocks.put.mockResolvedValue({ data: { id: "i1" } });
});

describe("formulário — os campos personalizados", () => {
  it("cada tipo aparece com o controle certo: caixa, número, seleção e texto", () => {
    render(<FormularioDoImovel campos={CAMPOS} />);

    expect((screen.getByLabelText("Piscina") as HTMLInputElement).type).toBe("checkbox");
    expect((screen.getByLabelText("Andar") as HTMLInputElement).inputMode).toBe("decimal");
    const sol = screen.getByLabelText("Posição do sol") as HTMLSelectElement;
    expect(sol.tagName).toBe("SELECT");
    expect([...sol.options].map((o) => o.value)).toEqual(["", "Manhã", "Tarde"]);
    expect((screen.getByLabelText("Observação") as HTMLInputElement).type).toBe("text");
  });

  it("sem campos personalizados, a seção nem aparece", () => {
    render(<FormularioDoImovel campos={[]} />);

    expect(screen.queryByText("Outros campos")).toBeNull();
  });

  it("os valores gravados voltam ao editar", () => {
    render(<FormularioDoImovel id="i1" inicial={rascunhoDoImovel(GRAVADO)} campos={CAMPOS} />);

    expect((screen.getByLabelText("Piscina") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Andar") as HTMLInputElement).value).toBe("12");
    expect((screen.getByLabelText("Posição do sol") as HTMLSelectElement).value).toBe("Tarde");
    expect((screen.getByLabelText("Observação") as HTMLInputElement).value).toBe("Chave na portaria");
  });

  it("salvar envia os valores, no tipo de cada campo, dentro de `campos`", async () => {
    render(<FormularioDoImovel id="i1" inicial={rascunhoDoImovel(GRAVADO)} campos={CAMPOS} />);

    fireEvent.click(screen.getByLabelText("Piscina"));
    fireEvent.change(screen.getByLabelText("Andar"), { target: { value: "3,5" } });
    fireEvent.change(screen.getByLabelText("Posição do sol"), { target: { value: "Manhã" } });
    fireEvent.change(screen.getByLabelText("Observação"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("salvar-imovel"));

    await waitFor(() =>
      expect(mocks.put).toHaveBeenCalledWith(
        "/api/v1/imoveis/i1",
        expect.objectContaining({
          nome: "Casa com pátio",
          campos: { c1: false, c2: 3.5, c3: "Manhã", c4: null },
        }),
      ),
    );
  });

  it("número inválido: a mensagem aparece embaixo do campo e nada é enviado", async () => {
    render(<FormularioDoImovel id="i1" inicial={rascunhoDoImovel(GRAVADO)} campos={CAMPOS} />);

    fireEvent.change(screen.getByLabelText("Andar"), { target: { value: "térreo" } });
    fireEvent.click(screen.getByTestId("salvar-imovel"));

    expect(await screen.findByText("Use só números. Ex.: 12 ou 3,5")).toBeTruthy();
    expect(mocks.put).not.toHaveBeenCalled();
  });
});
