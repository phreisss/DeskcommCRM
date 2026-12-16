/**
 * AS FOTOS DO IMÓVEL (ticket M02) — puras.
 *
 * O imóvel é item do catálogo, então as fotos são as de `catalog_products.fotos`
 * (bucket `catalog-photos`, teto e formatos em `lib/catalogo/fotos.ts`): a
 * primeira é a capa, na lista e no WhatsApp. Reordenar é mandar a nova ordem
 * para a rota, que confere com `conferirNovaOrdem`.
 */

export function capaDoImovel(fotos: readonly string[] | null | undefined): string | null {
  return fotos?.[0] ?? null;
}

/**
 * A ordem nova depois de levar a foto de `de` para `para`. Botões de mover (e
 * não só arrastar) para funcionar no celular e no teclado. Posição fora da
 * lista devolve a ordem de antes; a lista recebida nunca é alterada.
 */
export function moverFoto(fotos: readonly string[], de: number, para: number): string[] {
  const nova = [...fotos];
  if (de < 0 || para < 0 || de >= nova.length || para >= nova.length) return nova;
  const [foto] = nova.splice(de, 1);
  nova.splice(para, 0, foto!);
  return nova;
}
