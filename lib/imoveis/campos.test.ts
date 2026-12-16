import { describe, expect, it } from "vitest";

import {
  CAMPOS_BASE,
  campoSchema,
  mensagensDoCampo,
  rascunhoDosValores,
  textoDoValor,
  valoresDoRascunho,
  type CampoPersonalizado,
} from "@/lib/imoveis/campos";

const piscina: CampoPersonalizado = {
  id: "c1",
  nome: "Piscina",
  tipo: "sim_nao",
  opcoes: null,
  usar_na_busca: true,
  posicao: 1,
};
const andar: CampoPersonalizado = { ...piscina, id: "c2", nome: "Andar", tipo: "numero", posicao: 2 };
const sol: CampoPersonalizado = {
  ...piscina,
  id: "c3",
  nome: "Posição do sol",
  tipo: "lista",
  opcoes: ["Manhã", "Tarde"],
  posicao: 3,
};
const obs: CampoPersonalizado = {
  ...piscina,
  id: "c4",
  nome: "Observação",
  tipo: "texto",
  usar_na_busca: false,
  posicao: 4,
};
const CAMPOS = [piscina, andar, sol, obs];

const erroDe = (corpo: unknown) => {
  const r = campoSchema.safeParse(corpo);
  return r.success ? {} : mensagensDoCampo(r.error);
};

describe("campoSchema — criar um campo", () => {
  it("aceita os quatro tipos", () => {
    for (const tipo of ["sim_nao", "numero", "texto"] as const) {
      expect(campoSchema.safeParse({ nome: "Campo", tipo }).success).toBe(true);
    }
    expect(campoSchema.parse({ nome: " Vista ", tipo: "lista", opcoes: [" Mar ", "Cidade"] })).toEqual({
      nome: "Vista",
      tipo: "lista",
      opcoes: ["Mar", "Cidade"],
      usar_na_busca: false,
    });
  });

  it("nome vazio, tipo ausente e lista sem opções têm mensagem", () => {
    expect(erroDe({ nome: " ", tipo: "sim_nao" })).toEqual({ nome: "Dê um nome ao campo." });
    expect(erroDe({ nome: "Vista", tipo: "lista", opcoes: [] })).toEqual({
      opcoes: "Escreva pelo menos uma opção.",
    });
    expect(erroDe({ nome: "Vista", tipo: "lista" })).toEqual({
      opcoes: "Escreva pelo menos uma opção.",
    });
    expect(erroDe({ nome: "Vista" })).toEqual({ tipo: "Escolha o tipo do campo." });
  });

  it("opções repetidas (sem contar maiúscula e espaço) e opção vazia são recusadas", () => {
    expect(erroDe({ nome: "Vista", tipo: "lista", opcoes: ["Mar", " mar "] })).toEqual({
      opcoes: "Cada opção aparece uma vez só.",
    });
    expect(erroDe({ nome: "Vista", tipo: "lista", opcoes: ["Mar", "  "] })).toEqual({
      opcoes: "Opção vazia não vale.",
    });
  });

  it("campo que não é lista não leva opções (são descartadas)", () => {
    expect(campoSchema.parse({ nome: "Elevador", tipo: "sim_nao", opcoes: ["a"] })).not.toHaveProperty(
      "opcoes",
    );
  });

  it("texto não pode ser usado na busca", () => {
    expect(erroDe({ nome: "Nota", tipo: "texto", usar_na_busca: true })).toEqual({
      usar_na_busca: "Campo de texto não entra na busca.",
    });
  });

  it("nome de campo-base é recusado, sem contar maiúscula e acento", () => {
    expect(erroDe({ nome: "quartos", tipo: "numero" })).toEqual({
      nome: "Esse nome já é de um campo-base.",
    });
    expect(erroDe({ nome: "AREA", tipo: "numero" })).toEqual({
      nome: "Esse nome já é de um campo-base.",
    });
  });

  it("os campos-base cobrem o cadastro inteiro do M02", () => {
    expect(CAMPOS_BASE.map((c) => c.rotulo)).toEqual(
      expect.arrayContaining(["Título", "Preço", "Cidade", "Quartos", "Situação", "Fotos"]),
    );
  });
});

describe("valoresDoRascunho — o que a pessoa preencheu vira o corpo da API", () => {
  it("converte cada tipo: caixa → booleano, número com vírgula → número, lista e texto → texto", () => {
    expect(
      valoresDoRascunho(CAMPOS, { c1: true, c2: "1.250,5", c3: "Manhã", c4: " Chave na portaria " }),
    ).toEqual({ ok: true, valores: { c1: true, c2: 1250.5, c3: "Manhã", c4: "Chave na portaria" } });
  });

  it("vazio vira nulo (tira o valor); caixa desmarcada é 'não'", () => {
    expect(valoresDoRascunho(CAMPOS, { c1: false, c2: "", c3: "", c4: "  " })).toEqual({
      ok: true,
      valores: { c1: false, c2: null, c3: null, c4: null },
    });
  });

  it("todo campo entra no corpo, mesmo sem nada no rascunho", () => {
    expect(valoresDoRascunho(CAMPOS, {})).toEqual({
      ok: true,
      valores: { c1: false, c2: null, c3: null, c4: null },
    });
  });

  it("número inválido e opção fora da lista têm mensagem no campo", () => {
    expect(valoresDoRascunho(CAMPOS, { c2: "doze", c3: "Noite" })).toEqual({
      ok: false,
      erros: { "campo:c2": "Use só números. Ex.: 12 ou 3,5", "campo:c3": "Escolha uma das opções." },
    });
  });

  it("texto acima de 500 caracteres é recusado", () => {
    expect(valoresDoRascunho(CAMPOS, { c4: "x".repeat(501) })).toEqual({
      ok: false,
      erros: { "campo:c4": "Use até 500 caracteres." },
    });
  });
});

describe("rascunhoDosValores e textoDoValor — o gravado volta para a tela", () => {
  it("o valor gravado vira o rascunho da edição, no formato que a pessoa digitou", () => {
    expect(rascunhoDosValores(CAMPOS, { c1: true, c2: 1250.5, c3: "Tarde" })).toEqual({
      c1: true,
      c2: "1250,5",
      c3: "Tarde",
      c4: "",
    });
  });

  it("ida e volta: o rascunho do gravado produz os mesmos valores", () => {
    const gravado = { c1: true, c2: 12, c3: "Manhã", c4: "Chave" };
    expect(valoresDoRascunho(CAMPOS, rascunhoDosValores(CAMPOS, gravado))).toEqual({
      ok: true,
      valores: gravado,
    });
  });

  it("a ficha mostra Sim/Não e o número no formato brasileiro", () => {
    expect(textoDoValor(piscina, true)).toBe("Sim");
    expect(textoDoValor(piscina, false)).toBe("Não");
    expect(textoDoValor(andar, 1250.5)).toBe("1.250,5");
    expect(textoDoValor(sol, "Manhã")).toBe("Manhã");
  });
});
