import { describe, expect, it } from "vitest";

import { filtrarImoveis, lerFiltros, type ImovelDaLista } from "@/lib/imoveis/filtros";

const imovel = (id: string, campos: Partial<ImovelDaLista>): ImovelDaLista => ({
  id,
  nome: id,
  preco_cents: 0,
  finalidade: "venda",
  tipo: "casa",
  cidade: "Gravataí",
  bairro: null,
  quartos: null,
  status: "disponivel",
  ...campos,
});

const lista = [
  imovel("casa-gravatai", { cidade: "Gravataí", finalidade: "venda", preco_cents: 45_000_000, quartos: 3 }),
  imovel("ap-poa", { cidade: "Porto Alegre", finalidade: "aluguel", preco_cents: 250_000, quartos: 2 }),
  imovel("ap-poa-ambos", { cidade: "Porto Alegre", finalidade: "venda_e_aluguel", preco_cents: 60_000_000, quartos: 1 }),
  imovel("casa-vendida", { cidade: "Gravataí", finalidade: "venda", preco_cents: 30_000_000, quartos: 4, status: "vendido" }),
  imovel("terreno", { cidade: "Canoas", finalidade: "venda", preco_cents: 9_000_000, quartos: null, tipo: "terreno" }),
];
const ids = (filtros: Parameters<typeof filtrarImoveis>[1]) => filtrarImoveis(lista, filtros).map((i) => i.id);

describe("filtros da lista de imóveis", () => {
  it("sem filtro, todos voltam", () => {
    expect(ids({})).toHaveLength(5);
  });

  it("cidade casa sem diferenciar maiúscula nem acento", () => {
    expect(ids({ cidade: "gravatai" })).toEqual(["casa-gravatai", "casa-vendida"]);
    expect(ids({ cidade: " PORTO ALEGRE " })).toEqual(["ap-poa", "ap-poa-ambos"]);
  });

  it("finalidade: quem está à venda E para alugar aparece nos dois filtros", () => {
    expect(ids({ finalidade: "aluguel" })).toEqual(["ap-poa", "ap-poa-ambos"]);
    expect(ids({ finalidade: "venda" })).toEqual(["casa-gravatai", "ap-poa-ambos", "casa-vendida", "terreno"]);
  });

  it("faixa de preço inclui as duas pontas", () => {
    expect(ids({ precoMinCents: 30_000_000, precoMaxCents: 45_000_000 })).toEqual(["casa-gravatai", "casa-vendida"]);
    expect(ids({ precoMaxCents: 250_000 })).toEqual(["ap-poa"]);
  });

  it("quartos é 'a partir de'; imóvel sem quartos informados não entra", () => {
    expect(ids({ quartosMin: 3 })).toEqual(["casa-gravatai", "casa-vendida"]);
  });

  it("'disponíveis' tira vendido, alugado, reservado e inativo", () => {
    expect(ids({ status: "disponivel" })).not.toContain("casa-vendida");
    expect(ids({ status: "disponivel" })).toHaveLength(4);
  });

  it("os filtros se somam", () => {
    expect(ids({ cidade: "Gravataí", finalidade: "venda", quartosMin: 3, status: "disponivel" })).toEqual(["casa-gravatai"]);
  });
});

describe("lerFiltros — o endereço da lista vira filtro", () => {
  it("lê os valores válidos", () => {
    const p = new URLSearchParams("cidade=Canoas&finalidade=aluguel&preco_min_cents=100&preco_max_cents=900&quartos_min=2&status=disponivel");
    expect(lerFiltros(p)).toEqual({
      cidade: "Canoas",
      finalidade: "aluguel",
      precoMinCents: 100,
      precoMaxCents: 900,
      quartosMin: 2,
      status: "disponivel",
    });
  });

  it("ignora o que não é válido em vez de falhar a lista", () => {
    const p = new URLSearchParams("cidade=%20&finalidade=permuta&preco_min_cents=abc&quartos_min=-1&status=sumiu");
    expect(lerFiltros(p)).toEqual({});
  });
});
