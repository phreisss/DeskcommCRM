"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import {
  FINALIDADES,
  ROTULO_DA_FINALIDADE,
  ROTULO_DO_STATUS,
  STATUS_DO_IMOVEL,
} from "@/lib/imoveis/cadastro";
import type { FiltrosDeImoveis } from "@/lib/imoveis/filtros";
import { parseReaisToCents } from "@/lib/money";
import { Funnel } from "@/lib/ui/icons";

import { CLASSE_DO_SELECT } from "./_formulario";

const reais = (cents: number | undefined) =>
  cents === undefined ? "" : (cents / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 });

/**
 * Os filtros moram na URL (`lerFiltros`, `lib/imoveis/filtros.ts`): o link
 * filtrado se compartilha e sobrevive ao recarregar. A pessoa digita reais; a
 * URL leva centavos, como a API.
 */
export function FiltrosDaLista({ atuais }: { atuais: FiltrosDeImoveis }) {
  const t = useT();
  const router = useRouter();
  const [cidade, setCidade] = React.useState(atuais.cidade ?? "");
  const [finalidade, setFinalidade] = React.useState<string>(atuais.finalidade ?? "");
  const [precoMin, setPrecoMin] = React.useState(reais(atuais.precoMinCents));
  const [precoMax, setPrecoMax] = React.useState(reais(atuais.precoMaxCents));
  const [quartos, setQuartos] = React.useState(
    atuais.quartosMin === undefined ? "" : String(atuais.quartosMin),
  );
  const [status, setStatus] = React.useState<string>(atuais.status ?? "");
  const algumFiltro = Object.keys(atuais).length > 0;
  // No celular os filtros ficam recolhidos: abertos, ocupavam a primeira tela
  // inteira (medido em 360 px) e os imóveis só apareciam rolando.
  const [aberto, setAberto] = React.useState(false);
  const quantos = Object.keys(atuais).length;

  function aplicar(e: React.FormEvent) {
    e.preventDefault();
    const q = new URLSearchParams();
    if (cidade.trim()) q.set("cidade", cidade.trim());
    if (finalidade) q.set("finalidade", finalidade);
    const min = precoMin.trim() ? parseReaisToCents(precoMin, "BRL") : null;
    if (min !== null) q.set("preco_min_cents", String(min));
    const max = precoMax.trim() ? parseReaisToCents(precoMax, "BRL") : null;
    if (max !== null) q.set("preco_max_cents", String(max));
    if (quartos) q.set("quartos_min", quartos);
    if (status) q.set("status", status);
    const qs = q.toString();
    router.push(qs ? `/app/imoveis?${qs}` : "/app/imoveis");
  }

  return (
    <div className="flex flex-col gap-3">
      <Button
        type="button"
        variant="outline"
        className="self-start lg:hidden"
        aria-expanded={aberto}
        aria-controls="filtros-imoveis"
        onClick={() => setAberto((v) => !v)}
        data-testid="abrir-filtros"
      >
        <Funnel aria-hidden className="size-4" />
        {t("Filtros")}
        {quantos > 0 ? <span className="text-text-muted tabular-nums">({quantos})</span> : null}
      </Button>
      <form
        id="filtros-imoveis"
        onSubmit={aplicar}
        role="search"
        aria-label={t("Filtrar imóveis")}
        className={`${aberto ? "grid" : "hidden"} grid-cols-2 gap-3 sm:grid-cols-3 lg:grid lg:grid-cols-[1.4fr_1fr_1fr_1fr_0.8fr_1fr_auto] lg:items-end`}
        data-testid="filtros-imoveis"
      >
        <div className="col-span-2 sm:col-span-1">
          <Label htmlFor="filtro-cidade" className="mb-1 block text-xs text-text-muted">
            {t("Cidade")}
          </Label>
          <Input id="filtro-cidade" value={cidade} onChange={(e) => setCidade(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="filtro-finalidade" className="mb-1 block text-xs text-text-muted">
            {t("Finalidade")}
          </Label>
          <select
            id="filtro-finalidade"
            value={finalidade}
            onChange={(e) => setFinalidade(e.target.value)}
            className={CLASSE_DO_SELECT}
          >
            <option value="">{t("Todas")}</option>
            {FINALIDADES.filter((f) => f !== "venda_e_aluguel").map((f) => (
              <option key={f} value={f}>
                {t(ROTULO_DA_FINALIDADE[f])}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="filtro-status" className="mb-1 block text-xs text-text-muted">
            {t("Situação")}
          </Label>
          <select
            id="filtro-status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className={CLASSE_DO_SELECT}
          >
            <option value="">{t("Todas")}</option>
            {STATUS_DO_IMOVEL.map((s) => (
              <option key={s} value={s}>
                {t(s === "disponivel" ? "Disponíveis" : ROTULO_DO_STATUS[s])}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="filtro-preco-min" className="mb-1 block text-xs text-text-muted">
            {t("Preço mínimo (R$)")}
          </Label>
          <Input
            id="filtro-preco-min"
            inputMode="decimal"
            value={precoMin}
            onChange={(e) => setPrecoMin(e.target.value)}
            className="tabular-nums"
          />
        </div>
        <div>
          <Label htmlFor="filtro-preco-max" className="mb-1 block text-xs text-text-muted">
            {t("Preço máximo (R$)")}
          </Label>
          <Input
            id="filtro-preco-max"
            inputMode="decimal"
            value={precoMax}
            onChange={(e) => setPrecoMax(e.target.value)}
            className="tabular-nums"
          />
        </div>
        <div>
          <Label htmlFor="filtro-quartos" className="mb-1 block text-xs text-text-muted">
            {t("Quartos")}
          </Label>
          <select
            id="filtro-quartos"
            value={quartos}
            onChange={(e) => setQuartos(e.target.value)}
            className={CLASSE_DO_SELECT}
          >
            <option value="">{t("Qualquer")}</option>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {`${n}+`}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-2 flex gap-2 sm:col-span-3 lg:col-span-1">
          <Button type="submit" className="flex-1 lg:flex-none" data-testid="aplicar-filtros">
            {t("Filtrar")}
          </Button>
          {algumFiltro ? (
            <Button type="button" variant="ghost" onClick={() => router.push("/app/imoveis")}>
              {t("Limpar")}
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}
