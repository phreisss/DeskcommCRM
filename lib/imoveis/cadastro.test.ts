import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { imovelSchema, MENSAGENS_DO_CADASTRO, mensagensDoCadastro } from "@/lib/imoveis/cadastro";

describe("MENSAGENS_DO_CADASTRO — o conjunto fechado que a tela traduz", () => {
  /**
   * Mensagem nova no schema (ou nos formatos de dinheiro do rascunho) sem linha
   * na tabela sairia em português para quem usa a tela em espanhol.
   */
  it("toda mensagem escrita no schema e no rascunho está na tabela", () => {
    const fontes = ["lib/imoveis/cadastro.ts", "lib/imoveis/rascunho.ts"].map((f) =>
      readFileSync(f, "utf8"),
    );
    const escritas = new Set<string>();
    for (const fonte of fontes) {
      for (const m of fonte.matchAll(/message: "([^"]+)"/g)) escritas.add(m[1]!);
      for (const m of fonte.matchAll(/const MSG_[A-Z_]+ = "([^"]+)"/g)) escritas.add(m[1]!);
    }
    expect(escritas.size).toBeGreaterThan(15);
    const fora = [...escritas].filter((m) => !(m in MENSAGENS_DO_CADASTRO));
    expect(fora).toEqual([]);
  });
});

const valido = {
  nome: "Casa com pátio no Centro",
  preco_cents: 45_000_000,
  finalidade: "venda",
  tipo: "casa",
  cidade: "Gravataí",
};

describe("cadastro de imóvel — o que entra", () => {
  it("aceita o mínimo e completa o status como disponível", () => {
    const r = imovelSchema.parse(valido);
    expect(r.status).toBe("disponivel");
    expect(r.preco_cents).toBe(45_000_000);
  });

  it("aceita todos os campos-base", () => {
    const r = imovelSchema.parse({
      ...valido,
      descricao: "Três quartos, pátio grande.",
      bairro: "Centro",
      condominio_cents: 55_000,
      quartos: 3,
      suites: 1,
      vagas: 2,
      area_m2: 120.5,
      link: "https://exemplo.test/casa-1",
      status: "reservado",
    });
    expect(r).toMatchObject({ bairro: "Centro", condominio_cents: 55_000, quartos: 3, area_m2: 120.5, status: "reservado" });
  });

  it("tira espaços das pontas e trata texto opcional vazio como ausente", () => {
    const r = imovelSchema.parse({ ...valido, cidade: "  Canoas ", bairro: "   ", link: "" });
    expect(r.cidade).toBe("Canoas");
    expect(r.bairro).toBeUndefined();
    expect(r.link).toBeUndefined();
  });
});

describe("cadastro de imóvel — campo obrigatório vazio tem mensagem clara", () => {
  it("cada obrigatório ausente aponta o próprio campo, em português", () => {
    const r = imovelSchema.safeParse({});
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(mensagensDoCadastro(r.error)).toEqual({
      nome: "Informe o título do imóvel.",
      preco_cents: "Informe o preço.",
      finalidade: "Escolha se é venda, aluguel ou os dois.",
      tipo: "Escolha o tipo do imóvel.",
      cidade: "Informe a cidade.",
    });
  });

  it("título e cidade só com espaços contam como vazios", () => {
    const r = imovelSchema.safeParse({ ...valido, nome: "   ", cidade: " " });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(mensagensDoCadastro(r.error)).toEqual({
      nome: "Informe o título do imóvel.",
      cidade: "Informe a cidade.",
    });
  });

  it("valores fora da régua têm mensagem própria", () => {
    const r = imovelSchema.safeParse({
      ...valido,
      preco_cents: -1,
      condominio_cents: -5,
      quartos: 120,
      area_m2: 0,
      link: "javascript:alert(1)",
    });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(mensagensDoCadastro(r.error)).toEqual({
      preco_cents: "O preço não pode ser negativo.",
      condominio_cents: "O condomínio não pode ser negativo.",
      quartos: "Use um número de 0 a 99.",
      area_m2: "A área precisa ser maior que zero.",
      link: "O link precisa começar com http:// ou https://.",
    });
  });

  it("dinheiro só em centavos inteiros", () => {
    const r = imovelSchema.safeParse({ ...valido, preco_cents: 1250.5 });
    expect(r.success).toBe(false);
  });
});
