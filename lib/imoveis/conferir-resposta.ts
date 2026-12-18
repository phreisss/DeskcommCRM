/**
 * A CONFERÊNCIA DA RESPOSTA (ticket M05, critério 5) — pura.
 *
 * "Nenhum preço, endereço ou imóvel citado na resposta deixa de existir no
 * resultado da busca." Esta função lê o texto que a Lia mandaria e aponta cada
 * citação que não veio de `buscarImoveis`:
 *
 * - preço: todo valor em dinheiro ("R$ 380.000,00", "350 mil", "R$ 1,2 milhão")
 *   tem de ser o preço de um imóvel do resultado, ou um valor que a própria
 *   pessoa pediu ("até 400 mil" repetido de volta não é invenção);
 * - imóvel: código da imobiliária que não veio no resultado;
 * - endereço: bairro da imobiliária que não veio no resultado;
 * - link: endereço web que não é o link de um imóvel do resultado.
 *
 * Só aponta o que a imobiliária TEM e a busca não trouxe, mais todo preço e
 * link: um bairro que a imobiliária nem tem não é vazamento de catálogo.
 *
 * Por decisão do M05, é TESTE, não trava no envio (a trava fica para o M10).
 */
import { nomeComparavel } from "@/lib/imoveis/campos";

import type { ImovelEncontrado, PedidoDeBusca } from "./busca-da-lia";

export type CitacaoForaDaBusca = { tipo: "preco" | "imovel" | "bairro" | "link"; trecho: string };

export interface EntradaDaConferencia {
  imoveis: readonly ImovelEncontrado[];
  pedido: PedidoDeBusca;
  /** Todos os códigos e bairros da imobiliária — o que existe e pode vazar. */
  catalogo: { codigos: readonly string[]; bairros: readonly string[] };
}

export interface Conferencia {
  ok: boolean;
  fora_da_busca: CitacaoForaDaBusca[];
}

/** Valor em dinheiro: com "R$" ou com "mil"/"milhão" — "3 quartos" não é preço. */
const DINHEIRO =
  /(R\$\s?)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?(\s?(?:mil|milh(?:ão|ao|ões|oes))\b)?/gi;

const LINK = /https?:\/\/[^\s<>()]+/gi;

function centavosDe(inteiro: string, decimal: string | undefined, grandeza: string | undefined): number {
  const numero = Number(`${inteiro.replace(/\./g, "")}.${decimal ?? "0"}`);
  const g = (grandeza ?? "").trim().toLowerCase();
  const fator = g === "" ? 1 : g === "mil" ? 1_000 : 1_000_000;
  return Math.round(numero * fator * 100);
}

const semPontuacaoFinal = (url: string) => url.replace(/[.,;:!?]+$/, "");

export function conferirResposta(texto: string, entrada: EntradaDaConferencia): Conferencia {
  const fora: CitacaoForaDaBusca[] = [];

  const precosPermitidos = new Set<number>(entrada.imoveis.map((i) => i.preco_cents));
  if (entrada.pedido.preco_max_cents !== undefined) precosPermitidos.add(entrada.pedido.preco_max_cents);
  if (entrada.pedido.preco_min_cents !== undefined) precosPermitidos.add(entrada.pedido.preco_min_cents);

  const semLinks = texto.replace(LINK, " ");
  for (const m of semLinks.matchAll(DINHEIRO)) {
    const [trecho, moeda, inteiro, decimal, grandeza] = m;
    if (!moeda && !grandeza) continue;
    if (!precosPermitidos.has(centavosDe(inteiro!, decimal, grandeza))) fora.push({ tipo: "preco", trecho: trecho.trim() });
  }

  const codigosDoResultado = new Set(entrada.imoveis.map((i) => i.codigo.toLowerCase()));
  const textoMinusculo = texto.toLowerCase();
  for (const codigo of entrada.catalogo.codigos) {
    if (codigosDoResultado.has(codigo.toLowerCase())) continue;
    if (textoMinusculo.includes(codigo.toLowerCase())) fora.push({ tipo: "imovel", trecho: codigo });
  }

  const bairrosDoResultado = new Set(entrada.imoveis.map((i) => nomeComparavel(i.bairro ?? "")));
  const textoComparavel = nomeComparavel(texto);
  for (const bairro of entrada.catalogo.bairros) {
    const b = nomeComparavel(bairro);
    if (b === "" || bairrosDoResultado.has(b)) continue;
    if (textoComparavel.includes(b)) fora.push({ tipo: "bairro", trecho: bairro });
  }

  const linksDoResultado = new Set(entrada.imoveis.flatMap((i) => (i.link ? [i.link] : [])));
  for (const m of texto.matchAll(LINK)) {
    const url = semPontuacaoFinal(m[0]);
    if (!linksDoResultado.has(url)) fora.push({ tipo: "link", trecho: url });
  }

  return { ok: fora.length === 0, fora_da_busca: fora };
}
