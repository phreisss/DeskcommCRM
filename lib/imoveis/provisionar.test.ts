/**
 * O perfil imobiliário de uma empresa (M00) — o PLANO, sem banco.
 *
 * `planejarProvisionamento` recebe o que a empresa já tem e devolve só o que
 * falta. É nele que mora a regra inteira; o adaptador que lê e grava no banco é
 * fino de propósito.
 */
import { describe, expect, it } from "vitest";

import { planejarProvisionamento, type EstadoDaEmpresa } from "./provisionar";

/** A empresa como o gatilho `trg_seed_default_pipeline_for_org` a deixa: só o funil "Pedidos". */
function empresaRecemCriada(): EstadoDaEmpresa {
  return {
    funis: [
      {
        id: "funil-pedidos",
        slug: "pedidos",
        ehPadrao: true,
        arquivado: false,
        negocios: 0,
        vocabulario: {},
        etapas: [
          { slug: "carrinho_abandonado", nome: "Carrinho abandonado" },
          { slug: "pago", nome: "Pago" },
          { slug: "cancelado", nome: "Cancelado" },
        ],
      },
    ],
    agentes: [],
    tetoMensalCents: null,
    numeros: [],
    modulosDesligados: [],
  };
}

/** O funil imobiliário completo, escrito à mão — como o banco o devolve depois da 1ª rodada. */
function funilImobiliarioCompleto() {
  return {
    id: "funil-imob",
    slug: "imobiliario",
    ehPadrao: true,
    arquivado: false,
    negocios: 0,
    vocabulario: { lead: "Cliente", won: "Fechado" },
    etapas: [
      { slug: "novo", nome: "Novo" },
      { slug: "em_atendimento", nome: "Em atendimento" },
      { slug: "visita_marcada", nome: "Visita marcada" },
      { slug: "pos_visita", nome: "Pós-visita" },
      { slug: "proposta", nome: "Proposta" },
      { slug: "fechado", nome: "Fechado" },
      { slug: "perdido", nome: "Perdido" },
    ],
  };
}

const OPCOES ={ modelo: "google/gemini-3.8-flash", tetoMensalCents: 50_000 };

describe("planejarProvisionamento", () => {
  it("empresa recém-criada ganha o funil imobiliário com as 7 etapas na ordem", () => {
    const plano = planejarProvisionamento(empresaRecemCriada(), OPCOES);

    const criar = plano.find((a) => a.tipo === "criar_funil");
    expect(criar?.tipo === "criar_funil" && criar.etapas.map((e) => e.nome)).toEqual([
      "Novo",
      "Em atendimento",
      "Visita marcada",
      "Pós-visita",
      "Proposta",
      "Fechado",
      "Perdido",
    ]);
  });

  it("o funil criado chama o lead de Cliente e o ganho de Fechado", () => {
    const plano = planejarProvisionamento(empresaRecemCriada(), OPCOES);

    const criar = plano.find((a) => a.tipo === "criar_funil");
    expect(criar?.tipo === "criar_funil" && criar.vocabulario).toEqual({ lead: "Cliente", won: "Fechado" });
  });

  it("empresa que já tem o funil imobiliário completo não ganha nenhuma ação de funil", () => {
    const estado = { ...empresaRecemCriada(), funis: [funilImobiliarioCompleto()] };

    const plano = planejarProvisionamento(estado, OPCOES);

    expect(plano.filter((a) => a.tipo.includes("funil") || a.tipo.includes("etapa"))).toEqual([]);
  });

  it("funil imobiliário pela metade ganha só as etapas que faltam", () => {
    const incompleto = funilImobiliarioCompleto();
    incompleto.etapas = incompleto.etapas.filter((e) => e.slug !== "pos_visita" && e.slug !== "perdido");
    const estado = { ...empresaRecemCriada(), funis: [incompleto] };

    const plano = planejarProvisionamento(estado, OPCOES);

    const criar = plano.find((a) => a.tipo === "criar_etapas");
    expect(criar?.tipo === "criar_etapas" && [criar.funilId, criar.etapas.map((e) => e.nome)]).toEqual([
      "funil-imob",
      ["Pós-visita", "Perdido"],
    ]);
  });

  it("o funil Pedidos semeado e sem negócios é arquivado", () => {
    const plano = planejarProvisionamento(empresaRecemCriada(), OPCOES);

    expect(plano).toContainEqual({ tipo: "arquivar_funil", funilId: "funil-pedidos" });
  });

  it("um funil com negócios nunca é arquivado", () => {
    const estado = empresaRecemCriada();
    estado.funis[0]!.negocios = 3;

    const plano = planejarProvisionamento(estado, OPCOES);

    expect(plano.filter((a) => a.tipo === "arquivar_funil")).toEqual([]);
  });

  it("funil imobiliário que existe mas não é o padrão volta a ser o padrão", () => {
    const funil = { ...funilImobiliarioCompleto(), ehPadrao: false };
    const estado = { ...empresaRecemCriada(), funis: [funil] };

    const plano = planejarProvisionamento(estado, OPCOES);

    expect(plano).toContainEqual({ tipo: "tornar_padrao", funilId: "funil-imob" });
  });

  it("empresa sem agente ganha a Lia com o Gemini Flash como agente padrão", () => {
    const plano = planejarProvisionamento(empresaRecemCriada(), OPCOES);

    expect(plano).toContainEqual({ tipo: "criar_agente", nome: "Lia", modelo: "google/gemini-3.8-flash" });
  });

  it("o nome do agente pode ser outro, escolhido pela imobiliária", () => {
    const plano = planejarProvisionamento(empresaRecemCriada(), { ...OPCOES, nomeDoAgente: "Bia" });

    expect(plano).toContainEqual({ tipo: "criar_agente", nome: "Bia", modelo: "google/gemini-3.8-flash" });
  });

  it("empresa que já tem agente padrão não ganha outro agente", () => {
    const estado = {
      ...empresaRecemCriada(),
      agentes: [{ id: "ag-1", nome: "Lia", modelo: "google/gemini-3.8-flash", ehPadrao: true }],
    };

    const plano = planejarProvisionamento(estado, OPCOES);

    expect(plano.filter((a) => a.tipo.includes("agente"))).toEqual([]);
  });

  it("agente padrão em outro modelo passa para o Gemini Flash", () => {
    const estado = {
      ...empresaRecemCriada(),
      agentes: [{ id: "ag-1", nome: "Atendente", modelo: "anthropic/claude-sonnet-4-6", ehPadrao: true }],
    };

    const plano = planejarProvisionamento(estado, OPCOES);

    expect(plano.filter((a) => a.tipo.includes("agente"))).toEqual([
      { tipo: "ajustar_modelo_do_agente", agenteId: "ag-1", modelo: "google/gemini-3.8-flash" },
    ]);
  });

  it("empresa sem teto de gasto ganha o teto mensal informado", () => {
    const plano = planejarProvisionamento(empresaRecemCriada(), OPCOES);

    expect(plano).toContainEqual({ tipo: "definir_teto", tetoMensalCents: 50_000 });
  });

  it("teto já igual ao informado não gera ação", () => {
    const estado = { ...empresaRecemCriada(), tetoMensalCents: 50_000 };

    const plano = planejarProvisionamento(estado, OPCOES);

    expect(plano.filter((a) => a.tipo === "definir_teto")).toEqual([]);
  });

  it("número já conectado ganha a proteção de envio: seg a sáb, 9h às 20h, 30 por hora", () => {
    const estado = { ...empresaRecemCriada(), numeros: [{ channelSessionId: "num-1", protecao: null }] };

    const plano = planejarProvisionamento(estado, OPCOES);

    expect(plano).toContainEqual({
      tipo: "proteger_numero",
      channelSessionId: "num-1",
      protecao: {
        window_start_hour: 9,
        window_end_hour: 20,
        prospeccao_dias: [1, 2, 3, 4, 5, 6],
        conversas_novas_por_hora: 30,
      },
    });
  });

  it("número que já tem a proteção não gera ação", () => {
    const protecao = {
      window_start_hour: 9,
      window_end_hour: 20,
      prospeccao_dias: [1, 2, 3, 4, 5, 6],
      conversas_novas_por_hora: 30,
    };
    const estado = { ...empresaRecemCriada(), numeros: [{ channelSessionId: "num-1", protecao }] };

    const plano = planejarProvisionamento(estado, OPCOES);

    expect(plano.filter((a) => a.tipo === "proteger_numero")).toEqual([]);
  });

  it("os recursos marcados Desligar que a empresa pode desligar saem para ela", () => {
    const plano = planejarProvisionamento(empresaRecemCriada(), OPCOES);

    const desligar = plano.find((a) => a.tipo === "desligar_modulos");
    expect(desligar?.tipo === "desligar_modulos" && [...desligar.modulos].sort()).toEqual([
      "cold_call",
      "conferir_whatsapp",
      "mcp_por_agente",
      "setores",
    ]);
  });

  it("rodar sobre uma imobiliária já provisionada não gera nenhuma ação", () => {
    const estado: EstadoDaEmpresa = {
      funis: [funilImobiliarioCompleto()],
      agentes: [{ id: "ag-1", nome: "Lia", modelo: "google/gemini-3.8-flash", ehPadrao: true }],
      tetoMensalCents: 50_000,
      numeros: [
        {
          channelSessionId: "num-1",
          protecao: {
            window_start_hour: 9,
            window_end_hour: 20,
            prospeccao_dias: [1, 2, 3, 4, 5, 6],
            conversas_novas_por_hora: 30,
          },
        },
      ],
      modulosDesligados: ["setores", "conferir_whatsapp", "mcp_por_agente", "cold_call"],
    };

    expect(planejarProvisionamento(estado, OPCOES)).toEqual([]);
  });
});
