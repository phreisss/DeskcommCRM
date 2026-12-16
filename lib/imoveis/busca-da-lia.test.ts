/**
 * A BUSCA DA LIA (ticket M05) — a regra pura por trás de `crm_buscar_imoveis`.
 *
 * Os valores esperados são literais escritos a partir do ticket
 * (`docs/imobiliario/tickets.md`, M05), não recalculados pela regra.
 */
import { describe, expect, it } from "vitest";

import type { CampoPersonalizado } from "@/lib/imoveis/campos";
import type { Imovel } from "@/lib/imoveis/servidor";

import { buscarImoveis } from "./busca-da-lia";

let sequencia = 0;
function imovel(parcial: Partial<Imovel>): Imovel {
  sequencia += 1;
  return {
    id: `00000000-0000-4000-8000-${String(sequencia).padStart(12, "0")}`,
    codigo: `IMV-${sequencia}`,
    nome: `Imóvel ${sequencia}`,
    descricao: null,
    preco_cents: 30_000_000,
    moeda: "BRL",
    fotos: ["org/produto/capa.jpg"],
    finalidade: "venda",
    tipo: "casa",
    cidade: "Gravataí",
    bairro: "Centro",
    condominio_cents: null,
    quartos: 3,
    suites: null,
    vagas: null,
    area_m2: null,
    link: null,
    status: "disponivel",
    updated_at: "2026-12-16T12:00:00Z",
    campos: {},
    ...parcial,
  };
}

const SEM_CAMPOS: CampoPersonalizado[] = [];

describe("buscarImoveis", () => {
  it("casa em Gravataí até 400 mil com 3 quartos: só os disponíveis compatíveis, no máximo 3, com legenda", () => {
    const imoveis = [
      imovel({ codigo: "C1", preco_cents: 38_000_000, bairro: "Centro", link: "https://exemplo.test/c1" }),
      imovel({ codigo: "C2", preco_cents: 35_000_000, bairro: "Parque dos Anjos" }),
      imovel({ codigo: "C3", preco_cents: 39_900_000, bairro: "Morada do Vale", quartos: 4 }),
      imovel({ codigo: "C4", preco_cents: 32_000_000, bairro: "Salgado Filho" }),
      imovel({ codigo: "CARA", preco_cents: 45_000_000 }),
      imovel({ codigo: "VENDIDA", preco_cents: 30_000_000, status: "vendido" }),
      imovel({ codigo: "APTO", tipo: "apartamento" }),
      imovel({ codigo: "CANOAS", cidade: "Canoas" }),
      imovel({ codigo: "2Q", quartos: 2 }),
    ];

    const r = buscarImoveis(imoveis, SEM_CAMPOS, {
      tipo: "casa",
      cidade: "gravatai",
      preco_max_cents: 40_000_000,
      quartos_min: 3,
    });

    expect(r.total_compativeis).toBe(4);
    expect(r.imoveis.map((i) => i.codigo)).toEqual(["C4", "C2", "C1"]);
    expect(r.imoveis[2]).toMatchObject({
      codigo: "C1",
      preco_cents: 38_000_000,
      quartos: 3,
      bairro: "Centro",
      link: "https://exemplo.test/c1",
      legenda: "Casa · 3 quartos · Centro, Gravataí · R$ 380.000,00\nhttps://exemplo.test/c1",
    });
  });

  describe("sem resultado", () => {
    it("sugere flexibilizar o critério que, sozinho, traria imóveis — sem citar nenhum imóvel", () => {
      const imoveis = [
        imovel({ codigo: "CARA1", preco_cents: 45_000_000, bairro: "Centro" }),
        imovel({ codigo: "CARA2", preco_cents: 48_000_000, bairro: "Parque dos Anjos" }),
      ];

      const r = buscarImoveis(imoveis, SEM_CAMPOS, { cidade: "Gravataí", preco_max_cents: 40_000_000 });

      expect(r.imoveis).toEqual([]);
      expect(r.sugestao).toEqual({ criterio: "preco_max_cents", compativeis_sem_ele: 2 });
      expect(JSON.stringify(r)).not.toMatch(/CARA|450\.000|480\.000|Centro|Parque/);
    });

    it("quando nenhum critério sozinho resolve, a sugestão é perguntar o que a pessoa aceita mudar", () => {
      const imoveis = [imovel({ cidade: "Canoas", preco_cents: 90_000_000 })];

      const r = buscarImoveis(imoveis, SEM_CAMPOS, { cidade: "Gravataí", preco_max_cents: 40_000_000 });

      expect(r.imoveis).toEqual([]);
      expect(r.sugestao).toEqual({ criterio: null, compativeis_sem_ele: 0 });
    });
  });

  describe("campos personalizados", () => {
    const PISCINA: CampoPersonalizado = {
      id: "campo-piscina",
      nome: "Piscina",
      tipo: "sim_nao",
      opcoes: null,
      usar_na_busca: true,
      posicao: 0,
    };
    const CHURRASQUEIRA: CampoPersonalizado = {
      id: "campo-churrasqueira",
      nome: "Churrasqueira",
      tipo: "sim_nao",
      opcoes: null,
      usar_na_busca: false,
      posicao: 1,
    };
    const CAMPOS = [PISCINA, CHURRASQUEIRA];

    it("'com piscina' filtra pelo campo marcado 'usar na busca', pelo nome que a pessoa usou", () => {
      const imoveis = [
        imovel({ codigo: "COM", campos: { "campo-piscina": true } }),
        imovel({ codigo: "SEM", campos: { "campo-piscina": false } }),
        imovel({ codigo: "NAO_INFORMADO" }),
      ];

      const r = buscarImoveis(imoveis, CAMPOS, { campos: { piscina: true } });

      expect(r.imoveis.map((i) => i.codigo)).toEqual(["COM"]);
    });

    it("campo NÃO marcado 'usar na busca' nunca filtra, e a resposta diz que foi ignorado", () => {
      const imoveis = [
        imovel({ codigo: "COM", campos: { "campo-churrasqueira": true } }),
        imovel({ codigo: "SEM", campos: { "campo-churrasqueira": false } }),
      ];

      const r = buscarImoveis(imoveis, CAMPOS, { campos: { Churrasqueira: true } });

      expect(r.imoveis.map((i) => i.codigo).sort()).toEqual(["COM", "SEM"]);
      expect(r.criterios_ignorados).toEqual(["Churrasqueira"]);
    });

    it("a descrição do imóvel nunca é usada como filtro, nem quando cita o que foi pedido", () => {
      const imoveis = [
        imovel({ codigo: "DESCRICAO", descricao: "Linda casa com piscina e churrasqueira" }),
      ];

      const r = buscarImoveis(imoveis, CAMPOS, { campos: { Piscina: true } });

      expect(r.imoveis).toEqual([]);
    });
  });
});
