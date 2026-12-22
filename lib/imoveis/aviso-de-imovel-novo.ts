/**
 * O AVISO DE IMÓVEL NOVO (ticket M08) — as regras puras, sem banco e sem rede.
 *
 * Quando um imóvel entra (pela tela, pela planilha do M04 ou pelo feed do
 * M09), o módulo procura leads antigos cuja última busca gravada (M05) combina
 * com ele, e põe um aviso na fila de cada um. Aqui moram as decisões sobre uma
 * pessoa e um imóvel; o banco e o envio ficam em `aviso-de-imovel-novo.servidor.ts`.
 */

import { z } from "zod";

import { buscarImoveis, legendaDoImovel, type PedidoDeBusca } from "@/lib/imoveis/busca-da-lia";
import { FINALIDADES, TIPOS_DE_IMOVEL } from "@/lib/imoveis/cadastro";
import { linkDoWhatsApp } from "@/lib/imoveis/encaminhamento";
import type { CampoPersonalizado } from "@/lib/imoveis/campos";
import type { Imovel } from "@/lib/imoveis/servidor";
import { janelaDaEspera, primeiroInstanteNoHorario, type HorarioDaEspera } from "@/lib/followup/espera-no-horario";

/** A situação do lead que a regra lê (`crm_leads.status`: open, won, lost). */
export interface LeadParaAvisar {
  status: string;
  /** A última mensagem da conversa do contato; `null` quando nunca houve conversa. */
  ultimaConversaEm: string | null;
}

const UM_DIA_MS = 24 * 60 * 60 * 1000;

/**
 * Lead antigo: o Perdido, na hora; o aberto, quando está sem conversa há mais
 * que o prazo do gestor (ou nunca conversou). O ganho nunca: quem já fechou
 * negócio não recebe oferta de imóvel novo pela automação.
 */
export function ehLeadAntigo(lead: LeadParaAvisar, prazoDias: number, agora: Date): boolean {
  if (lead.status === "lost") return true;
  if (lead.status !== "open") return false;
  if (lead.ultimaConversaEm === null) return true;
  return agora.getTime() - new Date(lead.ultimaConversaEm).getTime() > prazoDias * UM_DIA_MS;
}

/**
 * A busca gravada em `imoveis_buscas.criterios` (M05), relida com Zod: é jsonb,
 * e um valor fora do formato não pode virar "sem filtro" e casar com tudo.
 * Chaves que a busca da Lia não usa são ignoradas.
 */
const buscaGravadaSchema = z.object({
  cidade: z.string().trim().min(1).optional(),
  finalidade: z.enum(FINALIDADES).optional(),
  tipo: z.enum(TIPOS_DE_IMOVEL).optional(),
  preco_min_cents: z.number().int().nonnegative().optional(),
  preco_max_cents: z.number().int().nonnegative().optional(),
  quartos_min: z.number().int().nonnegative().optional(),
  campos: z.record(z.string(), z.union([z.boolean(), z.number(), z.string()])).optional(),
});

/**
 * O imóvel combina com a busca quando a busca da Lia o devolveria — a MESMA
 * régua (`buscarImoveis`), para o aviso nunca oferecer o que a Lia recusaria
 * (imóvel que não está disponível, fora da faixa, sem o campo pedido). Busca
 * vazia ou ilegível não combina: sem critério, o aviso seria para todo mundo.
 */
export function combinaComABusca(
  imovel: Imovel,
  campos: readonly CampoPersonalizado[],
  criterios: unknown,
): boolean {
  const lida = buscaGravadaSchema.safeParse(criterios);
  if (!lida.success) return false;
  const busca = lida.data as PedidoDeBusca;
  const temCriterio =
    busca.cidade !== undefined ||
    busca.finalidade !== undefined ||
    busca.tipo !== undefined ||
    busca.preco_min_cents !== undefined ||
    busca.preco_max_cents !== undefined ||
    busca.quartos_min !== undefined ||
    Object.keys(busca.campos ?? {}).length > 0;
  if (!temCriterio) return false;
  return buscarImoveis([imovel], campos, busca).total_compativeis === 1;
}

/**
 * Decisão do dono do produto (22/12/2026): no máximo um aviso a cada 7 dias por
 * lead. Quem garante é `fn_imobiliario_enfileirar_aviso`, no banco, com trava
 * por contato — uma planilha com 50 imóveis casa com o mesmo cliente 50 vezes
 * quase ao mesmo tempo, e uma conferência aqui deixaria dois passarem. O número
 * mora AQUI e vai como parâmetro: uma regra, um lugar.
 */
export const INTERVALO_ENTRE_AVISOS_DIAS = 7;

/** O horário do aviso ao cliente (ticket M08): segunda a sábado, das 9h às 20h. */
export const HORARIO_DO_AVISO: HorarioDaEspera = { start: "09:00", end: "20:00", weekdays: [1, 2, 3, 4, 5, 6] };

/** Decisão do dono do produto (22/12/2026): 30 avisos por hora por número, além da proteção do canal. */
export const TETO_DE_AVISOS_POR_HORA = 30;

const UMA_HORA_MS = 60 * 60 * 1000;

export type MomentoDoAviso =
  | { pode: true }
  | { pode: false; motivo: "fora_da_janela" | "teto_horario"; tentarEm: Date };

/**
 * Pode sair agora? A janela é a do número (fuso), pela mesma conta de
 * calendário do resumo do M06 e da espera do follow-up. O teto conta os avisos
 * que ESTE número mandou na última hora corrida: o 31º espera o mais antigo
 * sair da conta, em vez de tentar a cada tique. Ritmo é espera, nunca falha.
 */
export function quandoAvisar(
  agora: Date,
  fuso: string | null | undefined,
  enviadosNaUltimaHora: readonly string[],
): MomentoDoAviso {
  const abre = primeiroInstanteNoHorario(agora, janelaDaEspera(HORARIO_DO_AVISO, fuso));
  if (abre.getTime() > agora.getTime()) return { pode: false, motivo: "fora_da_janela", tentarEm: abre };

  const naHora = enviadosNaUltimaHora
    .map((iso) => new Date(iso).getTime())
    .filter((t) => agora.getTime() - t < UMA_HORA_MS)
    .sort((a, b) => a - b);
  if (naHora.length >= TETO_DE_AVISOS_POR_HORA) {
    return { pode: false, motivo: "teto_horario", tentarEm: new Date(naHora[0]! + UMA_HORA_MS) };
  }
  return { pode: true };
}
/**
 * O texto do aviso. A descrição do imóvel é a MESMA legenda da busca da Lia
 * (`legendaDoImovel`), para o cliente ver o imóvel do mesmo jeito nos dois
 * caminhos. A saída escrita ("SAIR") é uma que `lib/opt-out/deteccao.ts`
 * reconhece: quem responder isso é bloqueado pela regra única do produto.
 */
export function mensagemDoAviso(entrada: { nome: string | null; imovel: Imovel }): string {
  const primeiroNome = entrada.nome?.trim().split(/\s+/)[0] ?? "";
  const saudacao = primeiroNome ? `Oi, ${primeiroNome}!` : "Oi!";
  return [
    `${saudacao} Entrou um imóvel que combina com o que você procurava:`,
    "",
    legendaDoImovel(entrada.imovel),
    "",
    "Quer ver as fotos?",
    "",
    'Se não quiser mais receber estes avisos, responda "SAIR".',
  ].join("\n");
}

/**
 * O que o corretor dono recebe no WhatsApp quando o cliente responde ao aviso.
 * Mesmo formato do resumo do M06 (rótulo: valor), com a primeira linha da
 * legenda do imóvel — o link do imóvel o corretor já tem no cadastro.
 */
export function respostaAoCorretor(entrada: { nome: string | null; telefone: string | null; imovel: Imovel }): string {
  const nome = entrada.nome?.trim();
  const telefone = entrada.telefone?.trim();
  return [
    "Cliente respondeu ao aviso de imóvel novo",
    ...(nome ? [`Nome: ${nome}`] : []),
    `Imóvel: ${entrada.imovel.codigo} — ${legendaDoImovel(entrada.imovel).split("\n")[0]}`,
    ...(telefone ? [`Conversar: ${linkDoWhatsApp(telefone)}`] : []),
  ].join("\n");
}
