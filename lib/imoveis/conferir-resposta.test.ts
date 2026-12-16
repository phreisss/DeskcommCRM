/**
 * A CONFERÊNCIA DA RESPOSTA (ticket M05, critério 5): nenhum preço, endereço ou
 * imóvel citado pela Lia deixa de existir no resultado da busca.
 */
import { describe, expect, it } from "vitest";

import type { ImovelEncontrado } from "./busca-da-lia";
import { conferirResposta } from "./conferir-resposta";

const C1: ImovelEncontrado = {
  codigo: "GRV-101",
  tipo: "casa",
  preco_cents: 38_000_000,
  moeda: "BRL",
  quartos: 3,
  bairro: "Centro",
  cidade: "Gravataí",
  link: "https://exemplo.test/grv-101",
  legenda: "Casa · 3 quartos · Centro, Gravataí · R$ 380.000,00\nhttps://exemplo.test/grv-101",
};

/** O que a imobiliária tem e NÃO veio na busca — o que a Lia não pode citar. */
const CATALOGO = { codigos: ["GRV-101", "GRV-202"], bairros: ["Centro", "Parque dos Anjos"] };

const conferir = (texto: string) =>
  conferirResposta(texto, { imoveis: [C1], pedido: { preco_max_cents: 40_000_000 }, catalogo: CATALOGO });

describe("conferirResposta", () => {
  it("resposta que só cita o que veio da busca passa", () => {
    const r = conferir(
      "Achei uma casa no Centro de Gravataí por R$ 380.000,00, com 3 quartos (GRV-101): https://exemplo.test/grv-101. " +
        "Fica dentro do seu teto de 400 mil.",
    );

    expect(r).toEqual({ ok: true, fora_da_busca: [] });
  });

  it("preço que não está no resultado é apontado, escrito de qualquer jeito", () => {
    expect(conferir("Tenho uma por R$ 350.000,00.").fora_da_busca).toEqual([{ tipo: "preco", trecho: "R$ 350.000,00" }]);
    expect(conferir("Sai por 350 mil.").fora_da_busca).toEqual([{ tipo: "preco", trecho: "350 mil" }]);
    expect(conferir("Custa R$ 1,2 milhão.").fora_da_busca).toEqual([{ tipo: "preco", trecho: "R$ 1,2 milhão" }]);
  });

  it("imóvel, bairro e link da imobiliária que não vieram na busca são apontados", () => {
    const r = conferir("Também tem o GRV-202 no Parque dos Anjos: https://exemplo.test/grv-202");

    expect(r.ok).toBe(false);
    expect(r.fora_da_busca).toEqual([
      { tipo: "imovel", trecho: "GRV-202" },
      { tipo: "bairro", trecho: "Parque dos Anjos" },
      { tipo: "link", trecho: "https://exemplo.test/grv-202" },
    ]);
  });
});
