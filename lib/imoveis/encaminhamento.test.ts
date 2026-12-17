import { describe, expect, it } from "vitest";

import { quandoEnviarResumo, resumoAoCorretor } from "./encaminhamento";

describe("quando o resumo sai (horário comercial: segunda a sábado, a partir das 8h)", () => {
  const SP = "America/Sao_Paulo";
  // 15/12/2026 é terça; 19/12, sábado; 20/12, domingo; 21/12, segunda. São Paulo é UTC-3.

  it("lead encaminhado às 2h da terça sai às 8h da terça", () => {
    expect(quandoEnviarResumo(new Date("2026-12-15T05:00:00Z"), SP).toISOString()).toBe("2026-12-15T11:00:00.000Z");
  });

  it("dentro do horário, sai na hora", () => {
    expect(quandoEnviarResumo(new Date("2026-12-16T17:00:00Z"), SP).toISOString()).toBe("2026-12-16T17:00:00.000Z");
  });

  it("domingo de manhã espera a segunda às 8h", () => {
    expect(quandoEnviarResumo(new Date("2026-12-20T13:00:00Z"), SP).toISOString()).toBe("2026-12-21T11:00:00.000Z");
  });

  it("sábado à noite, depois do fim do horário, espera a segunda às 8h", () => {
    expect(quandoEnviarResumo(new Date("2026-12-19T23:30:00Z"), SP).toISOString()).toBe("2026-12-21T11:00:00.000Z");
  });
});

describe("resumo ao corretor (M06)", () => {
  it("cliente que quer comprar: nome, tipo, busca, imóveis, prazo, financiamento, visita e o link wa.me", () => {
    const texto = resumoAoCorretor({
      tipo: "compra",
      nome: "Maria Souza",
      telefone: "+5551999998888",
      busca: { tipo: "casa", cidade: "Gravataí", preco_max_cents: 40000000, quartos_min: 3, campos: { piscina: true } },
      imoveis: [
        {
          codigo: "A-PISCINA",
          legenda: "Casa · 3 quartos · Parque dos Anjos, Gravataí · R$ 390.000,00\nhttps://imob.exemplo/a-piscina",
        },
      ],
      prazo: "até 3 meses",
      financiamento: "sim, já aprovado",
      visita: "sábado de manhã",
    });

    expect(texto).toBe(
      [
        "Novo cliente encaminhado",
        "Tipo: Compra",
        "Nome: Maria Souza",
        "Busca: Casa · Gravataí · até R$ 400.000,00 · 3+ quartos · piscina: sim",
        "Imóveis de interesse:",
        "• A-PISCINA — Casa · 3 quartos · Parque dos Anjos, Gravataí · R$ 390.000,00",
        "Prazo: até 3 meses",
        "Financiamento: sim, já aprovado",
        "Visita: sábado de manhã",
        "Conversar: https://wa.me/5551999998888",
      ].join("\n"),
    );
  });

  it("proprietário que quer anunciar: captação com endereço, tipo, finalidade e valor", () => {
    const texto = resumoAoCorretor({
      tipo: "captacao",
      nome: "João Lima",
      telefone: "+55 (51) 98888-7777",
      captacao: {
        endereco: "Rua das Flores, 120 - Centro, Gravataí",
        tipo: "apartamento",
        finalidade: "venda",
        valor_cents: 52000000,
      },
      visita: "qualquer dia depois das 18h",
    });

    expect(texto).toBe(
      [
        "Novo cliente encaminhado",
        "Tipo: Captação",
        "Nome: João Lima",
        "Imóvel: Apartamento para Venda",
        "Endereço: Rua das Flores, 120 - Centro, Gravataí",
        "Valor pedido: R$ 520.000,00",
        "Visita: qualquer dia depois das 18h",
        "Conversar: https://wa.me/5551988887777",
      ].join("\n"),
    );
  });

  it("o que o cliente não disse não vira linha vazia", () => {
    expect(resumoAoCorretor({ tipo: "aluguel", nome: "Ana", telefone: "+5551911112222" })).toBe(
      ["Novo cliente encaminhado", "Tipo: Aluguel", "Nome: Ana", "Conversar: https://wa.me/5551911112222"].join("\n"),
    );
  });
});
