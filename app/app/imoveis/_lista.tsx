"use client";

import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { useT } from "@/hooks/i18n/useT";
import { capaDoImovel } from "@/lib/imoveis/fotos";
import {
  ROTULO_DA_FINALIDADE,
  ROTULO_DO_STATUS,
  ROTULO_DO_TIPO,
  type StatusDoImovel,
} from "@/lib/imoveis/cadastro";
import type { Imovel } from "@/lib/imoveis/servidor";
import { formatCents } from "@/lib/money";
import { ImageSquare, MapPin } from "@/lib/ui/icons";

const VARIANTE_DO_STATUS: Record<StatusDoImovel, "success" | "warning" | "neutral" | "info"> = {
  disponivel: "success",
  reservado: "warning",
  vendido: "info",
  alugado: "info",
  inativo: "neutral",
};

/**
 * A lista de imóveis: a capa manda. Quem procura imóvel reconhece pela foto
 * antes de ler o título; o preço vem logo abaixo, em destaque.
 */
export function ListaDeImoveis({
  imoveis,
  urls,
}: {
  imoveis: Imovel[];
  urls: Record<string, string>;
}) {
  const t = useT();
  return (
    <ul className="grid gap-x-4 gap-y-6 sm:grid-cols-2 lg:grid-cols-3" data-testid="lista-imoveis">
      {imoveis.map((i) => {
        const capa = capaDoImovel(i.fotos);
        const url = capa ? urls[capa] : undefined;
        const medidas = [
          i.quartos !== null ? `${i.quartos} ${t(i.quartos === 1 ? "quarto" : "quartos")}` : null,
          i.vagas !== null ? `${i.vagas} ${t(i.vagas === 1 ? "vaga" : "vagas")}` : null,
          i.area_m2 !== null ? `${i.area_m2.toLocaleString("pt-BR")} m²` : null,
        ].filter(Boolean);
        return (
          <li key={i.id} data-testid="imovel-da-lista">
            <Link
              href={`/app/imoveis/${i.id}`}
              className="group flex flex-col gap-3 rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-4 focus-visible:outline-hidden"
            >
              <div className="relative overflow-hidden rounded-lg bg-surface-elevated">
                {url ? (
                  // URL assinada e curta, de outro host: `next/image` exigiria allowlist no build.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={url}
                    alt=""
                    loading="lazy"
                    className="aspect-[4/3] w-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.02]"
                    data-testid="capa-do-imovel"
                  />
                ) : (
                  <div className="flex aspect-[4/3] flex-col items-center justify-center gap-1 text-xs text-text-muted">
                    <ImageSquare aria-hidden className="size-7" />
                    {t("Sem foto")}
                  </div>
                )}
                <Badge variant={VARIANTE_DO_STATUS[i.status]} className="absolute top-2 left-2">
                  {t(ROTULO_DO_STATUS[i.status])}
                </Badge>
              </div>
              <div className="flex flex-col gap-1 px-0.5">
                <p className="text-lg font-semibold text-text tabular-nums">
                  {formatCents(i.preco_cents, i.moeda)}
                  {i.finalidade === "aluguel" ? (
                    <span className="text-sm font-normal text-text-muted">{t("/mês")}</span>
                  ) : null}
                </p>
                <h2 className="line-clamp-2 text-sm font-medium text-text group-hover:underline group-hover:underline-offset-4">
                  {i.nome}
                </h2>
                <p className="flex items-center gap-1 text-sm text-text-muted">
                  <MapPin aria-hidden className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {[i.bairro, i.cidade].filter(Boolean).join(", ")}
                  </span>
                </p>
                <p className="text-xs text-text-muted">
                  {[
                    t(ROTULO_DO_TIPO[i.tipo]),
                    t(ROTULO_DA_FINALIDADE[i.finalidade]),
                    ...medidas,
                  ].join(" · ")}
                </p>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
