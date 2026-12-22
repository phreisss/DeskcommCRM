"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

const PRAZO_MINIMO = 7;
const PRAZO_MAXIMO = 365;

/**
 * "Avisar leads antigos quando entrar imóvel que combina" — só o gestor vê (M08).
 * Desligado de fábrica. Ligado, cada imóvel novo é comparado com a última busca
 * que a Lia gravou de cada cliente; quem está Perdido, ou sem conversa há mais
 * dias que o prazo, recebe um aviso pelo WhatsApp — no máximo um por semana,
 * de segunda a sábado das 9h às 20h, até 30 por hora por número.
 *
 * Mesmo molde do repasse (M07): o interruptor grava no clique; o prazo, ao sair
 * do campo ou no Enter — e só se mudou e está na faixa (a mesma do banco).
 */
export function AvisoDeImovelNovo({ ligado, prazo }: { ligado: boolean; prazo: number }) {
  const t = useT();
  const router = useRouter();
  const [valor, setValor] = React.useState(ligado);
  const [dias, setDias] = React.useState(String(prazo));
  const [gravado, setGravado] = React.useState(prazo);
  const [salvando, setSalvando] = React.useState(false);

  const numero = Number(dias);
  const prazoValido = Number.isInteger(numero) && numero >= PRAZO_MINIMO && numero <= PRAZO_MAXIMO;

  async function ligar(novo: boolean) {
    setValor(novo);
    setSalvando(true);
    try {
      await apiClient.put("/api/v1/imoveis/configuracao", { aviso_imovel_novo_ligado: novo });
      toast.success(
        t(novo ? "Aviso ligado: imóvel novo que combina vai aos leads antigos" : "Aviso de imóvel novo desligado"),
      );
      router.refresh();
    } catch (e) {
      setValor(!novo);
      showApiError(e);
    } finally {
      setSalvando(false);
    }
  }

  async function gravarPrazo() {
    if (!prazoValido || numero === gravado) return;
    setSalvando(true);
    try {
      await apiClient.put("/api/v1/imoveis/configuracao", { aviso_imovel_novo_prazo_dias: numero });
      setGravado(numero);
      toast.success(`${t("Lead antigo depois de")} ${numero} ${t("dias sem conversa")}`);
      router.refresh();
    } catch (e) {
      setDias(String(gravado));
      showApiError(e);
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="rounded-lg border border-border px-4 py-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 max-w-prose">
          <label htmlFor="aviso-imovel-novo-ligado" className="text-sm font-medium">
            {t("Avisar leads antigos quando entrar imóvel que combina")}
          </label>
          <p className="mt-0.5 text-xs text-text-muted">
            {t("Quem está Perdido ou parou de conversar recebe pelo WhatsApp o imóvel que combina com a última busca. No máximo um aviso por semana para cada cliente, de segunda a sábado, das 9h às 20h.")}
          </p>
        </div>
        <Switch
          id="aviso-imovel-novo-ligado"
          checked={valor}
          disabled={salvando}
          onCheckedChange={(v) => void ligar(v)}
          data-testid="aviso-imovel-novo-ligado"
        />
      </div>

      {valor ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-3">
          <label htmlFor="aviso-imovel-novo-prazo" className="text-sm">
            {t("Lead antigo depois de quantos dias sem conversa")}
          </label>
          <Input
            id="aviso-imovel-novo-prazo"
            type="number"
            inputMode="numeric"
            min={PRAZO_MINIMO}
            max={PRAZO_MAXIMO}
            step={1}
            value={dias}
            disabled={salvando}
            aria-invalid={!prazoValido}
            aria-describedby="aviso-imovel-novo-prazo-ajuda"
            onChange={(e) => setDias(e.target.value)}
            onBlur={() => void gravarPrazo()}
            onKeyDown={(e) => {
              if (e.key === "Enter") void gravarPrazo();
            }}
            className="w-24 tabular-nums"
            data-testid="aviso-imovel-novo-prazo"
          />
          <p
            id="aviso-imovel-novo-prazo-ajuda"
            className={`text-xs ${prazoValido ? "text-text-muted" : "text-destructive"}`}
          >
            {prazoValido
              ? t("Quem está Perdido recebe sempre; quem está em aberto, só depois desse prazo.")
              : t("Use um número inteiro de 7 a 365.")}
          </p>
        </div>
      ) : null}
    </div>
  );
}
