/**
 * OS FILTROS DA LISTA DE IMÓVEIS (ticket M02) — puros.
 *
 * A lista de uma imobiliária cabe em memória (a rota lê com teto), e filtrar
 * aqui deixa UMA regra para a API e para os testes: cidade sem diferenciar
 * maiúscula nem acento, finalidade em que "venda e aluguel" aparece nos dois
 * filtros, faixa de preço com as duas pontas, e quartos "a partir de".
 */
import { FINALIDADES, STATUS_DO_IMOVEL, type Finalidade, type StatusDoImovel, type TipoDeImovel } from "@/lib/imoveis/cadastro";

export interface ImovelDaLista {
  id: string;
  nome: string;
  preco_cents: number;
  finalidade: Finalidade;
  tipo: TipoDeImovel;
  cidade: string;
  bairro: string | null;
  quartos: number | null;
  status: StatusDoImovel;
}

export interface FiltrosDeImoveis {
  cidade?: string;
  finalidade?: Finalidade;
  precoMinCents?: number;
  precoMaxCents?: number;
  quartosMin?: number;
  status?: StatusDoImovel;
}

/** "Gravataí" e " gravatai " são a mesma cidade. */
export function normalizarCidade(texto: string): string {
  return texto.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
}

function atendeFinalidade(do_imovel: Finalidade, pedida: Finalidade): boolean {
  if (pedida === "venda_e_aluguel") return do_imovel === "venda_e_aluguel";
  return do_imovel === pedida || do_imovel === "venda_e_aluguel";
}

export function filtrarImoveis<T extends ImovelDaLista>(imoveis: readonly T[], filtros: FiltrosDeImoveis): T[] {
  const cidade = filtros.cidade ? normalizarCidade(filtros.cidade) : null;
  return imoveis.filter((i) => {
    if (cidade && normalizarCidade(i.cidade) !== cidade) return false;
    if (filtros.finalidade && !atendeFinalidade(i.finalidade, filtros.finalidade)) return false;
    if (filtros.precoMinCents !== undefined && i.preco_cents < filtros.precoMinCents) return false;
    if (filtros.precoMaxCents !== undefined && i.preco_cents > filtros.precoMaxCents) return false;
    if (filtros.quartosMin !== undefined && (i.quartos === null || i.quartos < filtros.quartosMin)) return false;
    if (filtros.status && i.status !== filtros.status) return false;
    return true;
  });
}

function inteiroNaoNegativo(valor: string | null): number | undefined {
  if (valor === null || !/^\d{1,15}$/.test(valor.trim())) return undefined;
  return Number(valor.trim());
}

/**
 * O endereço da lista (`?cidade=…&finalidade=…`) vira filtro. Valor inválido é
 * IGNORADO, não recusado: um link velho ou digitado errado mostra a lista com
 * os filtros que sobraram, em vez de uma tela de erro.
 */
export function lerFiltros(params: URLSearchParams): FiltrosDeImoveis {
  const saida: FiltrosDeImoveis = {};
  const cidade = params.get("cidade")?.trim();
  if (cidade) saida.cidade = cidade.slice(0, 120);
  const finalidade = params.get("finalidade");
  if ((FINALIDADES as readonly string[]).includes(finalidade ?? "")) saida.finalidade = finalidade as Finalidade;
  const precoMin = inteiroNaoNegativo(params.get("preco_min_cents"));
  if (precoMin !== undefined) saida.precoMinCents = precoMin;
  const precoMax = inteiroNaoNegativo(params.get("preco_max_cents"));
  if (precoMax !== undefined) saida.precoMaxCents = precoMax;
  const quartos = inteiroNaoNegativo(params.get("quartos_min"));
  if (quartos !== undefined) saida.quartosMin = quartos;
  const status = params.get("status");
  if ((STATUS_DO_IMOVEL as readonly string[]).includes(status ?? "")) saida.status = status as StatusDoImovel;
  return saida;
}
