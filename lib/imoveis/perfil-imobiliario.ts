/**
 * O PERFIL IMOBILIÁRIO — o que toda imobiliária nova recebe (ticket M00).
 *
 * Declaração pura: nenhum banco, nenhuma rede. Quem aplica é
 * `lib/imoveis/provisionar.ts`, e o que está aqui é a única fonte desses
 * valores — o script e os testes leem daqui.
 *
 * Fonte das decisões: `docs/imobiliario/tickets.md`, seção "Configuração do
 * servidor das imobiliárias".
 */
import type { LeadStage } from "@/lib/agent-engine/agent/lead-state";
import type { ModuloOpcional, ModuloPorEmpresa } from "@/lib/instalacao/modulos";

export interface EtapaDoPerfil {
  nome: string;
  slug: string;
  /**
   * Quando o funcionário de IA move o cliente para cá. `is_won`/`is_lost` são
   * DERIVADOS disto (CHECK `crm_stages_hint_coerente_com_won_lost`), nunca
   * campos próprios — mesma regra de `lib/onboarding/proposta-de-funil.ts`.
   */
  passo: LeadStage;
}

/** As 7 etapas, na ordem do quadro. Mapeamento 1:1 com `LEAD_STAGES`, aprovado no M00. */
export const ETAPAS_IMOBILIARIAS: readonly EtapaDoPerfil[] = [
  { nome: "Novo", slug: "novo", passo: "new" },
  { nome: "Em atendimento", slug: "em_atendimento", passo: "contacted" },
  { nome: "Visita marcada", slug: "visita_marcada", passo: "qualifying" },
  { nome: "Pós-visita", slug: "pos_visita", passo: "qualified" },
  { nome: "Proposta", slug: "proposta", passo: "negotiating" },
  { nome: "Fechado", slug: "fechado", passo: "won" },
  { nome: "Perdido", slug: "perdido", passo: "lost" },
];

/**
 * A proteção de envio de cada número (colunas de `channel_knobs`).
 *
 * Só a janela de DISPARO (campanha, prospecção, retomada): `prospeccao_dias`
 * vai de 0 = domingo a 6 = sábado. `allow_sunday` fica de fora de propósito —
 * ele também fecha a janela de RESPOSTA, e calaria o agente no domingo.
 *
 * O ticket pede "30 mensagens por hora"; o knob que existe conta CONVERSAS
 * NOVAS por hora (`lib/messaging/ritmo-de-conversas-novas.ts`). Diferença
 * aceita no M00.
 */
export const PROTECAO_DE_ENVIO = {
  window_start_hour: 9,
  window_end_hour: 20,
  prospeccao_dias: [1, 2, 3, 4, 5, 6],
  conversas_novas_por_hora: 30,
} as const;

export type ProtecaoDeEnvio = {
  window_start_hour: number;
  window_end_hour: number;
  prospeccao_dias: readonly number[];
  conversas_novas_por_hora: number;
};

/**
 * Os recursos marcados "Desligar" no ticket que a EMPRESA pode desligar
 * (`MODULOS_POR_EMPRESA`, migration 9416). Os demais da lista são da
 * instalação e se desligam em `/admin/sistema` e `/admin/modulos` — o
 * servidor é o teto, e isto é a exceção por empresa.
 */
export const MODULOS_DESLIGADOS_NA_EMPRESA = [
  "setores",
  "conferir_whatsapp",
  "mcp_por_agente",
  "cold_call",
] as const satisfies readonly ModuloPorEmpresa[];

/**
 * Os módulos que o servidor das imobiliárias liga em `/admin/sistema` (e o
 * imobiliário, instalado em `/admin/modulos`): os marcados "Ligar" e os de
 * "Plano superior" no ticket (ligados no servidor
 * para poderem ser vendidos por empresa). Tudo o que não está aqui fica
 * desligado no servidor. Isto é a REFERÊNCIA da configuração — quem liga é o
 * dono do servidor, pela tela.
 */
export const MODULOS_LIGADOS_NO_SERVIDOR = [
  // Ligar
  "agencias",
  "cobranca",
  "catalogo_por_feed",
  "avisos",
  "painel_atendimento",
  // Plano superior
  "propostas",
  "fluxos_atendimento",
  "canal_webchat",
  "banco_externo",
  // O próprio módulo imobiliário (M01). É módulo de TABELA: instala-se em
  // `/admin/modulos`, não em `/admin/sistema`.
  "imobiliario",
] as const satisfies readonly ModuloOpcional[];

/** O que uma imobiliária enxerga: o servidor menos o que o perfil desliga nela. */
export function modulosDaImobiliaria(): ModuloOpcional[] {
  const desligados: readonly string[] = MODULOS_DESLIGADOS_NA_EMPRESA;
  return MODULOS_LIGADOS_NO_SERVIDOR.filter((m) => !desligados.includes(m));
}

/** O nome do agente quando a imobiliária não escolhe outro. */
export const NOME_PADRAO_DO_AGENTE = "Lia";

export const FUNIL_IMOBILIARIO = {
  nome: "Imobiliário",
  slug: "imobiliario",
  /** Chaves de `pipelineConfigPatchSchema.vocabulary` (`lib/schemas/settings.ts`). */
  vocabulario: { lead: "Cliente", won: "Fechado" },
} as const;
