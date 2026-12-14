/**
 * Provisionamento do perfil imobiliário (M00) — o PLANO.
 *
 * `planejarProvisionamento` é puro: recebe o que a empresa já tem e devolve a
 * lista de ações que faltam. Rodar de novo sobre uma empresa já provisionada
 * devolve lista vazia — é isso que torna o script idempotente.
 */
import type { ModuloPorEmpresa } from "@/lib/instalacao/modulos";

import {
  ETAPAS_IMOBILIARIAS,
  FUNIL_IMOBILIARIO,
  MODULOS_DESLIGADOS_NA_EMPRESA,
  NOME_PADRAO_DO_AGENTE,
  PROTECAO_DE_ENVIO,
  type EtapaDoPerfil,
  type ProtecaoDeEnvio,
} from "./perfil-imobiliario";

export interface EtapaExistente {
  slug: string;
  nome: string;
}

export interface FunilExistente {
  id: string;
  slug: string;
  ehPadrao: boolean;
  arquivado: boolean;
  /** Quantos negócios o funil tem — funil com negócio nunca é arquivado. */
  negocios: number;
  vocabulario: Record<string, unknown>;
  etapas: EtapaExistente[];
}

export interface AgenteExistente {
  id: string;
  nome: string;
  modelo: string;
  ehPadrao: boolean;
}

export interface NumeroExistente {
  channelSessionId: string;
  /** `null` = o número ainda não tem linha em `channel_knobs`. */
  protecao: ProtecaoDeEnvio | null;
}

export interface EstadoDaEmpresa {
  funis: FunilExistente[];
  agentes: AgenteExistente[];
  tetoMensalCents: number | null;
  numeros: NumeroExistente[];
  modulosDesligados: string[];
}

export interface OpcoesDoProvisionamento {
  modelo: string;
  tetoMensalCents: number;
  nomeDoAgente?: string;
}

export type AcaoDeProvisionamento =
  /** O funil nasce como PADRÃO da empresa: o adaptador tira o padrão dos outros. */
  | {
      tipo: "criar_funil";
      nome: string;
      slug: string;
      vocabulario: Readonly<Record<string, string>>;
      etapas: readonly EtapaDoPerfil[];
    }
  | { tipo: "criar_etapas"; funilId: string; etapas: readonly EtapaDoPerfil[] }
  | { tipo: "arquivar_funil"; funilId: string }
  | { tipo: "tornar_padrao"; funilId: string }
  /** O agente nasce como PADRÃO da empresa. */
  | { tipo: "criar_agente"; nome: string; modelo: string }
  | { tipo: "ajustar_modelo_do_agente"; agenteId: string; modelo: string }
  | { tipo: "definir_teto"; tetoMensalCents: number }
  | { tipo: "proteger_numero"; channelSessionId: string; protecao: ProtecaoDeEnvio }
  | { tipo: "desligar_modulos"; modulos: readonly ModuloPorEmpresa[] };

/**
 * O slug do funil de e-commerce que `trg_seed_default_pipeline_for_org` semeia
 * em toda empresa nova. Só ESTE é arquivado — funil que a imobiliária criou
 * por conta própria nunca é tocado.
 */
const SLUG_DO_FUNIL_SEMEADO = "pedidos";

function planejarFunil(estado: EstadoDaEmpresa): AcaoDeProvisionamento[] {
  const existente = estado.funis.find((f) => f.slug === FUNIL_IMOBILIARIO.slug);
  if (!existente) {
    return [
      {
        tipo: "criar_funil",
        nome: FUNIL_IMOBILIARIO.nome,
        slug: FUNIL_IMOBILIARIO.slug,
        vocabulario: FUNIL_IMOBILIARIO.vocabulario,
        etapas: ETAPAS_IMOBILIARIAS,
      },
    ];
  }
  const acoes: AcaoDeProvisionamento[] = [];
  const temos = new Set(existente.etapas.map((e) => e.slug));
  const faltam = ETAPAS_IMOBILIARIAS.filter((e) => !temos.has(e.slug));
  if (faltam.length > 0) acoes.push({ tipo: "criar_etapas", funilId: existente.id, etapas: faltam });
  if (!existente.ehPadrao) acoes.push({ tipo: "tornar_padrao", funilId: existente.id });
  return acoes;
}

/** Arquivar é lógico e reversível; funil com negócio fica, para não esconder histórico. */
function planejarArquivamento(estado: EstadoDaEmpresa): AcaoDeProvisionamento[] {
  return estado.funis
    .filter((f) => f.slug === SLUG_DO_FUNIL_SEMEADO && !f.arquivado && f.negocios === 0)
    .map((f) => ({ tipo: "arquivar_funil", funilId: f.id }));
}

/**
 * O agente padrão da empresa é o que atende. Já existindo um (o onboarding cria
 * o dele), ele é reaproveitado e só o modelo é acertado — o nome e o prompt que
 * a imobiliária escreveu ficam como estão.
 */
function planejarAgente(estado: EstadoDaEmpresa, opcoes: OpcoesDoProvisionamento): AcaoDeProvisionamento[] {
  const padrao = estado.agentes.find((a) => a.ehPadrao);
  if (!padrao) {
    return [{ tipo: "criar_agente", nome: opcoes.nomeDoAgente ?? NOME_PADRAO_DO_AGENTE, modelo: opcoes.modelo }];
  }
  return padrao.modelo === opcoes.modelo
    ? []
    : [{ tipo: "ajustar_modelo_do_agente", agenteId: padrao.id, modelo: opcoes.modelo }];
}

/** O teto informado no script é explícito: ele vence o que estiver gravado. */
function planejarTeto(estado: EstadoDaEmpresa, opcoes: OpcoesDoProvisionamento): AcaoDeProvisionamento[] {
  return estado.tetoMensalCents === opcoes.tetoMensalCents
    ? []
    : [{ tipo: "definir_teto", tetoMensalCents: opcoes.tetoMensalCents }];
}

function mesmaProtecao(a: ProtecaoDeEnvio, b: ProtecaoDeEnvio): boolean {
  return (
    a.window_start_hour === b.window_start_hour &&
    a.window_end_hour === b.window_end_hour &&
    a.conversas_novas_por_hora === b.conversas_novas_por_hora &&
    [...a.prospeccao_dias].sort().join() === [...b.prospeccao_dias].sort().join()
  );
}

/**
 * Só os números que JÁ existem: número conectado depois recebe a proteção na
 * próxima rodada do script (decisão do M00, sem tocar o núcleo).
 */
function planejarProtecao(estado: EstadoDaEmpresa): AcaoDeProvisionamento[] {
  return estado.numeros
    .filter((n) => !n.protecao || !mesmaProtecao(n.protecao, PROTECAO_DE_ENVIO))
    .map((n) => ({ tipo: "proteger_numero", channelSessionId: n.channelSessionId, protecao: PROTECAO_DE_ENVIO }));
}

function planejarModulos(estado: EstadoDaEmpresa): AcaoDeProvisionamento[] {
  const jaDesligados = new Set(estado.modulosDesligados);
  const faltam = MODULOS_DESLIGADOS_NA_EMPRESA.filter((m) => !jaDesligados.has(m));
  return faltam.length > 0 ? [{ tipo: "desligar_modulos", modulos: faltam }] : [];
}

export function planejarProvisionamento(
  estado: EstadoDaEmpresa,
  opcoes: OpcoesDoProvisionamento,
): AcaoDeProvisionamento[] {
  return [
    ...planejarFunil(estado),
    ...planejarArquivamento(estado),
    ...planejarAgente(estado, opcoes),
    ...planejarTeto(estado, opcoes),
    ...planejarProtecao(estado),
    ...planejarModulos(estado),
  ];
}
