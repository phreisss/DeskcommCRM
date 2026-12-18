/**
 * A CONFIRMAÇÃO DO CORRETOR E O REPASSE (ticket M07) — as regras puras.
 *
 * O corretor recebe o resumo (M06) e confirma respondendo "ok". Sem a
 * confirmação no prazo que o gestor definiu, o cliente passa ao próximo corretor
 * do rodízio e o gestor é avisado na Central. O prazo só anda no horário
 * comercial do resumo: um resumo que sai às 19h55 não vence às 20h10 com o
 * corretor já em casa — vence às 8h10 do dia seguinte.
 */

import { HORARIO_DO_RESUMO } from "@/lib/imoveis/encaminhamento";
import { janelaDaEspera, primeiroInstanteNoHorario } from "@/lib/followup/espera-no-horario";

import { selectRoundRobin, type RoutingCandidate } from "@/lib/routing/decide";

const MINUTO_MS = 60_000;

/**
 * O próximo corretor do repasse: a MESMA decisão do rodízio
 * (`selectRoundRobin`), entre os elegíveis do número, pulando quem já recebeu
 * este cliente. `null` quando todos já receberam — o repasse para ali e o
 * cliente fica sem dono, com aviso ao gestor; recomeçar a volta seria o laço que
 * o ticket proíbe.
 */
export function escolherProximoCorretor(
  elegiveis: readonly RoutingCandidate[],
  jaReceberam: Iterable<string>,
): string | null {
  const pular = new Set(jaReceberam);
  return selectRoundRobin(elegiveis.filter((c) => !pular.has(c.userId)));
}

/**
 * Quando vence o prazo do "ok": `minutos` de horário comercial a partir de
 * `inicio` (o envio do resumo), na janela do resumo (seg–sáb, 8h–20h, no fuso
 * da imobiliária).
 *
 * A conta anda minuto a minuto e pula o horário fechado inteiro de uma vez. O
 * prazo é curto (o gestor escolhe até 4 horas), então são no máximo 240 passos,
 * cada um uma pergunta à mesma régua do envio do resumo — nenhum relógio novo.
 */
export function vencimentoDoPrazo(inicio: Date, minutos: number, fuso: string | null | undefined): Date {
  const janela = janelaDaEspera(HORARIO_DO_RESUMO, fuso);
  let instante = new Date(Math.floor(inicio.getTime() / MINUTO_MS) * MINUTO_MS);
  let restantes = minutos;
  while (restantes > 0) {
    instante = primeiroInstanteNoHorario(instante, janela);
    instante = new Date(instante.getTime() + MINUTO_MS);
    restantes -= 1;
  }
  return instante;
}

/**
 * As respostas que confirmam, decididas pelo dono do produto em 18/12/2026:
 * "ok" e variações curtas. Tudo o mais segue como mensagem normal — um corretor
 * que escreve "ok, mas hoje não consigo" está dizendo outra coisa, e tratar isso
 * como confirmação seria prender o cliente com quem avisou que não vai atender.
 */
const CONFIRMACOES = new Set(["ok", "okay", "recebido", "ciente", "👍"]);

export function ehConfirmacaoDoCorretor(texto: string | null | undefined): boolean {
  if (!texto) return false;
  // Sem pontuação no fim e sem diferenciar maiúsculas: "Ok!" e "CIENTE." contam.
  const limpo = texto.trim().toLowerCase().replace(/[.!]+$/u, "");
  return CONFIRMACOES.has(limpo);
}
