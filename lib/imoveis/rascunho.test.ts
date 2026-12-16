import { describe, expect, it } from "vitest";

import { corpoDoRascunho, rascunhoDoImovel, RASCUNHO_VAZIO } from "./rascunho";

const CHEIO = {
  ...RASCUNHO_VAZIO,
  nome: "Casa com pátio",
  preco: "450.000,00",
  condominio: "380,50",
  finalidade: "venda",
  tipo: "casa",
  cidade: "Gravataí",
  bairro: "Centro",
  quartos: "3",
  suites: "1",
  vagas: "2",
  area: "140,5",
  link: "https://exemplo.com",
};

describe("corpoDoRascunho — o que a pessoa digitou vira o corpo da API", () => {
  it("dinheiro em reais vira centavos inteiros; área com vírgula vira número", () => {
    const r = corpoDoRascunho(CHEIO);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.corpo).toMatchObject({
      preco_cents: 45_000_000,
      condominio_cents: 38_050,
      quartos: 3,
      suites: 1,
      vagas: 2,
      area_m2: 140.5,
      status: "disponivel",
    });
  });

  it("obrigatórios vazios: uma mensagem por campo, as mesmas da API", () => {
    const r = corpoDoRascunho(RASCUNHO_VAZIO);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.erros).toMatchObject({
      nome: "Informe o título do imóvel.",
      preco_cents: "Informe o preço.",
      finalidade: "Escolha se é venda, aluguel ou os dois.",
      tipo: "Escolha o tipo do imóvel.",
      cidade: "Informe a cidade.",
    });
  });

  it("preço que não é dinheiro: mensagem no campo do preço, não 'Informe o preço'", () => {
    const r = corpoDoRascunho({ ...CHEIO, preco: "abc" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.erros.preco_cents).toBe("Escreva o preço assim: 450.000,00");
  });

  it("opcionais em branco não vão no corpo", () => {
    const r = corpoDoRascunho({ ...CHEIO, condominio: "", quartos: "", area: "", link: "" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // `JSON.stringify` não escreve chave `undefined`: não vai no corpo.
    const enviado = JSON.parse(JSON.stringify(r.corpo));
    expect(enviado).not.toHaveProperty("condominio_cents");
    expect(enviado).not.toHaveProperty("quartos");
    expect(enviado).not.toHaveProperty("area_m2");
    expect(enviado).not.toHaveProperty("link");
  });
});

describe("rascunhoDoImovel — editar começa do que está gravado", () => {
  it("centavos voltam em reais e a ida e volta não muda nada", () => {
    const r = corpoDoRascunho(CHEIO);
    if (!r.ok) throw new Error("rascunho cheio devia passar");
    const devolta = corpoDoRascunho(
      rascunhoDoImovel({
        ...r.corpo,
        codigo: "IMV-1",
        descricao: null,
        bairro: "Centro",
        link: "https://exemplo.com",
      } as never),
    );
    expect(devolta.ok && devolta.corpo).toMatchObject({
      preco_cents: 45_000_000,
      condominio_cents: 38_050,
      area_m2: 140.5,
    });
  });
});
