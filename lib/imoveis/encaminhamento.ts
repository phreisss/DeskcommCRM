/**
 * O ENCAMINHAMENTO AO CORRETOR (ticket M06) — as regras puras.
 *
 * A Lia qualifica o cliente e passa a conversa a um corretor. Quem escolhe o
 * corretor é a distribuição do número (rodízio ou pessoa fixa), a que já existe;
 * daqui sai o TEXTO que o corretor recebe no WhatsApp dele.
 *
 * O resumo leva o que o corretor precisa para ligar sem reler a conversa: tipo,
 * nome, a busca gravada no M05, os imóveis oferecidos, prazo, financiamento,
 * preferência de visita e o link wa.me do cliente. Nada além disso: a
 * transcrição fica na conversa, onde a permissão de quem lê é conferida.
 */
import {
  ROTULO_DA_FINALIDADE,
  ROTULO_DO_TIPO,
  type Finalidade,
  type TipoDeImovel,
} from "@/lib/imoveis/cadastro";
import type { PedidoDeBusca } from "@/lib/imoveis/busca-da-lia";
import { janelaDaEspera, primeiroInstanteNoHorario, type HorarioDaEspera } from "@/lib/followup/espera-no-horario";
import { formatCents } from "@/lib/money";

/**
 * O horário em que o resumo pode chegar ao corretor: segunda a sábado, das 8h
 * às 20h, no fuso da imobiliária. O ticket fixa a abertura (8h) e os dias; o
 * fim acompanha a janela de envio do número (20h, M00) — depois disso o resumo
 * espera a próxima manhã, em vez de acordar o corretor.
 *
 * A conta de calendário é a da espera no horário do follow-up
 * (`lib/followup/espera-no-horario`), que é a do horário de atendimento do
 * agente: nenhum relógio novo nasce aqui.
 */
export const HORARIO_DO_RESUMO: HorarioDaEspera = { start: "08:00", end: "20:00", weekdays: [1, 2, 3, 4, 5, 6] };

/** Quando o resumo sai: agora, se o horário está aberto; senão, na próxima abertura. */
export function quandoEnviarResumo(agora: Date, fuso: string | null | undefined): Date {
  return primeiroInstanteNoHorario(agora, janelaDaEspera(HORARIO_DO_RESUMO, fuso));
}

export const TIPOS_DE_ENCAMINHAMENTO = ["compra", "aluguel", "captacao"] as const;
export type TipoDeEncaminhamento = (typeof TIPOS_DE_ENCAMINHAMENTO)[number];

const ROTULO_DO_ENCAMINHAMENTO: Record<TipoDeEncaminhamento, string> = {
  compra: "Compra",
  aluguel: "Aluguel",
  captacao: "Captação",
};

export interface ImovelDeInteresse {
  codigo: string;
  /** A legenda que a Lia enviou (M05). Só a primeira linha entra no resumo: o link fica com o código. */
  legenda: string;
}

export interface ResumoDeCliente {
  tipo: "compra" | "aluguel";
  nome: string;
  /** E.164, com `+`. */
  telefone: string;
  busca?: PedidoDeBusca | null;
  imoveis?: readonly ImovelDeInteresse[];
  prazo?: string | null;
  financiamento?: string | null;
  visita?: string | null;
}

/** O imóvel que o proprietário quer anunciar. */
export interface DadosDaCaptacao {
  endereco: string;
  tipo: TipoDeImovel;
  finalidade: Finalidade;
  valor_cents: number;
}

export interface ResumoDeCaptacao {
  tipo: "captacao";
  nome: string;
  /** E.164, com `+`. */
  telefone: string;
  captacao: DadosDaCaptacao;
  visita?: string | null;
}

export type EntradaDoResumo = ResumoDeCliente | ResumoDeCaptacao;

/** O `Intl` separa "R$" do número com espaço inquebrável; no WhatsApp, espaço comum. */
function dinheiro(cents: number, moeda = "BRL"): string {
  return formatCents(cents, moeda).replace(/ /g, " ");
}

function textoDaBusca(b: PedidoDeBusca): string {
  const partes: string[] = [];
  if (b.tipo) partes.push(ROTULO_DO_TIPO[b.tipo]);
  if (b.cidade) partes.push(b.cidade);
  if (b.preco_min_cents !== undefined) partes.push(`a partir de ${dinheiro(b.preco_min_cents)}`);
  if (b.preco_max_cents !== undefined) partes.push(`até ${dinheiro(b.preco_max_cents)}`);
  if (b.quartos_min !== undefined) partes.push(`${b.quartos_min}+ quartos`);
  for (const [nome, valor] of Object.entries(b.campos ?? {})) {
    partes.push(`${nome}: ${valor === true ? "sim" : valor === false ? "não" : String(valor)}`);
  }
  return partes.join(" · ");
}

/** O link da conversa com o cliente (também usado pelo aviso de imóvel novo, M08). */
export function linkDoWhatsApp(telefone: string): string {
  return `https://wa.me/${telefone.replace(/\D/g, "")}`;
}

export function resumoAoCorretor(e: EntradaDoResumo): string {
  const linhas = ["Novo cliente encaminhado", `Tipo: ${ROTULO_DO_ENCAMINHAMENTO[e.tipo]}`, `Nome: ${e.nome}`];
  if (e.tipo === "captacao") {
    const c = e.captacao;
    linhas.push(`Imóvel: ${ROTULO_DO_TIPO[c.tipo]} para ${ROTULO_DA_FINALIDADE[c.finalidade]}`);
    linhas.push(`Endereço: ${c.endereco}`);
    linhas.push(`Valor pedido: ${dinheiro(c.valor_cents)}`);
    if (e.visita) linhas.push(`Visita: ${e.visita}`);
    linhas.push(`Conversar: ${linkDoWhatsApp(e.telefone)}`);
    return linhas.join("\n");
  }
  if (e.busca) {
    const busca = textoDaBusca(e.busca);
    if (busca) linhas.push(`Busca: ${busca}`);
  }
  if (e.imoveis && e.imoveis.length > 0) {
    linhas.push("Imóveis de interesse:");
    for (const i of e.imoveis) linhas.push(`• ${i.codigo} — ${i.legenda.split("\n")[0]}`);
  }
  if (e.prazo) linhas.push(`Prazo: ${e.prazo}`);
  if (e.financiamento) linhas.push(`Financiamento: ${e.financiamento}`);
  if (e.visita) linhas.push(`Visita: ${e.visita}`);
  linhas.push(`Conversar: ${linkDoWhatsApp(e.telefone)}`);
  return linhas.join("\n");
}
