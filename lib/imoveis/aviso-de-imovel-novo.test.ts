/**
 * O AVISO DE IMÓVEL NOVO (ticket M08) — as regras puras.
 *
 * Quem é lead antigo, se o imóvel combina com a última busca gravada do lead
 * (a mesma régua da busca da Lia, `buscarImoveis`), quando o mesmo lead pode
 * receber de novo e o texto da mensagem. O que acontece no banco e no envio é
 * provado em `tests/invariants/imobiliario-aviso-de-imovel-novo.test.ts`.
 */
import { describe, expect, it } from "vitest";

import type { CampoPersonalizado } from "@/lib/imoveis/campos";
import type { Imovel } from "@/lib/imoveis/servidor";

import { ehPedidoDeOptOut } from "@/lib/opt-out/deteccao";

import { combinaComABusca, ehLeadAntigo, mensagemDoAviso, quandoAvisar, respostaAoCorretor } from "./aviso-de-imovel-novo";

const AGORA = new Date("2026-12-22T15:00:00Z");

const PISCINA: CampoPersonalizado = {
  id: "c-piscina",
  nome: "Piscina",
  tipo: "sim_nao",
  opcoes: null,
  usar_na_busca: true,
  posicao: 1,
} as CampoPersonalizado;

function imovel(extra: Partial<Imovel> = {}): Imovel {
  return {
    id: "i1",
    codigo: "GRV-01",
    nome: "Casa com pátio",
    descricao: null,
    preco_cents: 38_000_000,
    moeda: "BRL",
    fotos: [],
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
    updated_at: "2026-12-22T12:00:00Z",
    campos: { "c-piscina": true },
    ...extra,
  };
}
const dias = (n: number) => new Date(AGORA.getTime() - n * 24 * 60 * 60 * 1000).toISOString();

describe("ehLeadAntigo", () => {
  it("Perdido é antigo na hora; aberto só depois do prazo sem conversa; ganho nunca", () => {
    expect(ehLeadAntigo({ status: "lost", ultimaConversaEm: dias(1) }, 30, AGORA)).toBe(true);
    expect(ehLeadAntigo({ status: "open", ultimaConversaEm: dias(31) }, 30, AGORA)).toBe(true);
    expect(ehLeadAntigo({ status: "open", ultimaConversaEm: dias(29) }, 30, AGORA)).toBe(false);
    expect(ehLeadAntigo({ status: "open", ultimaConversaEm: null }, 30, AGORA)).toBe(true);
    expect(ehLeadAntigo({ status: "won", ultimaConversaEm: dias(400) }, 30, AGORA)).toBe(false);
  });
});

describe("combinaComABusca", () => {
  const BUSCA = { cidade: "gravatai", finalidade: "venda", tipo: "casa", preco_max_cents: 40_000_000, quartos_min: 3 };

  it("o imóvel que a busca da Lia devolveria combina; o que ela recusaria, não", () => {
    expect(combinaComABusca(imovel(), [PISCINA], BUSCA)).toBe(true);
    expect(combinaComABusca(imovel({ preco_cents: 45_000_000 }), [PISCINA], BUSCA)).toBe(false);
    expect(combinaComABusca(imovel({ quartos: 2 }), [PISCINA], BUSCA)).toBe(false);
    expect(combinaComABusca(imovel({ cidade: "Canoas" }), [PISCINA], BUSCA)).toBe(false);
    expect(combinaComABusca(imovel({ finalidade: "aluguel" }), [PISCINA], BUSCA)).toBe(false);
  });

  it("o campo personalizado pedido conta, e imóvel que não está disponível nunca combina", () => {
    expect(combinaComABusca(imovel(), [PISCINA], { ...BUSCA, campos: { piscina: true } })).toBe(true);
    expect(
      combinaComABusca(imovel({ campos: { "c-piscina": false } }), [PISCINA], { ...BUSCA, campos: { piscina: true } }),
    ).toBe(false);
    expect(combinaComABusca(imovel({ status: "reservado" }), [PISCINA], BUSCA)).toBe(false);
  });

  it("busca gravada vazia ou ilegível não casa com tudo: não combina", () => {
    expect(combinaComABusca(imovel(), [PISCINA], {})).toBe(false);
    expect(combinaComABusca(imovel(), [PISCINA], null)).toBe(false);
    expect(combinaComABusca(imovel(), [PISCINA], { cidade: 42 })).toBe(false);
  });
});

describe("quandoAvisar", () => {
  const FUSO = "America/Sao_Paulo";
  const em = (iso: string) => new Date(iso);

  it("segunda a sábado das 9h às 20h no fuso do número; fora disso, espera a próxima abertura", () => {
    // 22/12/2026 é terça. 15:00 UTC = 12:00 em São Paulo.
    expect(quandoAvisar(em("2026-12-22T15:00:00Z"), FUSO, [])).toEqual({ pode: true });
    // Terça 20:30 local → quarta 9:00 local.
    expect(quandoAvisar(em("2026-12-22T23:30:00Z"), FUSO, [])).toEqual({
      pode: false,
      motivo: "fora_da_janela",
      tentarEm: em("2026-12-23T12:00:00Z"),
    });
    // Sábado 20:30 local e domingo ao meio-dia → segunda 9:00 local.
    expect(quandoAvisar(em("2026-12-26T23:30:00Z"), FUSO, [])).toMatchObject({ tentarEm: em("2026-12-28T12:00:00Z") });
    expect(quandoAvisar(em("2026-12-27T15:00:00Z"), FUSO, [])).toMatchObject({ tentarEm: em("2026-12-28T12:00:00Z") });
  });

  it("no máximo 30 avisos por hora no mesmo número; o 31º espera o mais antigo da hora sair da conta", () => {
    const agora = em("2026-12-22T15:00:00Z");
    const enviados = (n: number) =>
      Array.from({ length: n }, (_, i) => new Date(Date.parse("2026-12-22T14:20:00Z") + i * 60_000).toISOString());

    expect(quandoAvisar(agora, FUSO, enviados(29))).toEqual({ pode: true });
    expect(quandoAvisar(agora, FUSO, enviados(30))).toEqual({
      pode: false,
      motivo: "teto_horario",
      tentarEm: em("2026-12-22T15:20:00Z"),
    });
  });
});
describe("mensagemDoAviso", () => {
  it("cumprimenta pelo primeiro nome, descreve o imóvel como a Lia descreve e diz como sair", () => {
    const texto = mensagemDoAviso({ nome: "Marina Souza", imovel: imovel({ link: "https://imob.exemplo/grv-01" }) });

    expect(texto.split("\n")[0]).toBe("Oi, Marina! Entrou um imóvel que combina com o que você procurava:");
    expect(texto).toContain("Casa · 3 quartos · Centro, Gravataí · R$ 380.000,00");
    expect(texto).toContain("https://imob.exemplo/grv-01");
    expect(texto).toContain("Quer ver as fotos?");
    // A saída escrita na mensagem é a que a detecção do produto reconhece.
    expect(texto).toContain('responda "SAIR"');
    expect(ehPedidoDeOptOut("SAIR")).toBe(true);
  });

  it("sem nome, não inventa um", () => {
    expect(mensagemDoAviso({ nome: null, imovel: imovel() }).split("\n")[0]).toBe(
      "Oi! Entrou um imóvel que combina com o que você procurava:",
    );
    expect(mensagemDoAviso({ nome: "  ", imovel: imovel() }).startsWith("Oi! ")).toBe(true);
  });
});

describe("respostaAoCorretor", () => {
  it("diz ao corretor quem respondeu, a que imóvel, e dá o link da conversa", () => {
    expect(
      respostaAoCorretor({ nome: "Marina Souza", telefone: "+55 51 99999-8888", imovel: imovel({ link: "https://imob.exemplo/grv-01" }) }),
    ).toBe(
      [
        "Cliente respondeu ao aviso de imóvel novo",
        "Nome: Marina Souza",
        "Imóvel: GRV-01 — Casa · 3 quartos · Centro, Gravataí · R$ 380.000,00",
        "Conversar: https://wa.me/5551999998888",
      ].join("\n"),
    );
  });

  it("sem nome nem telefone, não inventa: as linhas somem", () => {
    expect(respostaAoCorretor({ nome: null, telefone: null, imovel: imovel() }).split("\n")).toEqual([
      "Cliente respondeu ao aviso de imóvel novo",
      "Imóvel: GRV-01 — Casa · 3 quartos · Centro, Gravataí · R$ 380.000,00",
    ]);
  });
});
