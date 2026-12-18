"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

const PRAZO_MINIMO = 5;
const PRAZO_MAXIMO = 240;

/**
 * "Repassar o cliente quando o corretor não confirmar" — só o gestor vê (M07).
 * Desligado de fábrica. Ligado, o corretor que não responde "ok" ao resumo no
 * prazo perde o cliente para o próximo do rodízio, e o gestor é avisado na
 * Central. O prazo conta só o horário comercial e vale na hora, inclusive para
 * resumos que já saíram.
 *
 * O interruptor grava no clique; o prazo, ao sair do campo ou no Enter — e só
 * se mudou e está na faixa (a mesma do banco).
 */
export function RepasseDoCorretor({ ligado, prazo }: { ligado: boolean; prazo: number }) {
  const t = useT();
  const router = useRouter();
  const [valor, setValor] = React.useState(ligado);
  const [minutos, setMinutos] = React.useState(String(prazo));
  const [gravado, setGravado] = React.useState(prazo);
  const [salvando, setSalvando] = React.useState(false);

  const numero = Number(minutos);
  const prazoValido = Number.isInteger(numero) && numero >= PRAZO_MINIMO && numero <= PRAZO_MAXIMO;

  async function ligar(novo: boolean) {
    setValor(novo);
    setSalvando(true);
    try {
      await apiClient.put("/api/v1/imoveis/configuracao", { repasse_ligado: novo });
      toast.success(
        t(novo ? "Repasse ligado: sem o ok no prazo, o cliente vai ao próximo corretor" : "Repasse desligado"),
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
      await apiClient.put("/api/v1/imoveis/configuracao", { prazo_do_ok_minutos: numero });
      setGravado(numero);
      toast.success(`${t("Prazo para o ok")}: ${numero} min`);
      router.refresh();
    } catch (e) {
      setMinutos(String(gravado));
      showApiError(e);
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="rounded-lg border border-border px-4 py-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 max-w-prose">
          <label htmlFor="repasse-ligado" className="text-sm font-medium">
            {t("Repassar o cliente quando o corretor não confirmar")}
          </label>
          <p className="mt-0.5 text-xs text-text-muted">
            {t("O corretor confirma respondendo \"ok\" ao resumo. Sem resposta no prazo, o cliente vai ao próximo do rodízio e você é avisado na Central.")}
          </p>
        </div>
        <Switch
          id="repasse-ligado"
          checked={valor}
          disabled={salvando}
          onCheckedChange={(v) => void ligar(v)}
          data-testid="repasse-ligado"
        />
      </div>

      {valor ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-3">
          <label htmlFor="prazo-do-ok" className="text-sm">
            {t("Prazo para o ok, em minutos")}
          </label>
          <Input
            id="prazo-do-ok"
            type="number"
            inputMode="numeric"
            min={PRAZO_MINIMO}
            max={PRAZO_MAXIMO}
            step={1}
            value={minutos}
            disabled={salvando}
            aria-invalid={!prazoValido}
            aria-describedby="prazo-do-ok-ajuda"
            onChange={(e) => setMinutos(e.target.value)}
            onBlur={() => void gravarPrazo()}
            onKeyDown={(e) => {
              if (e.key === "Enter") void gravarPrazo();
            }}
            className="w-24 tabular-nums"
            data-testid="prazo-do-ok"
          />
          <p id="prazo-do-ok-ajuda" className={`text-xs ${prazoValido ? "text-text-muted" : "text-destructive"}`}>
            {prazoValido
              ? t("Conta só o horário comercial (segunda a sábado, 8h às 20h).")
              : t("Use um número inteiro de 5 a 240.")}
          </p>
        </div>
      ) : null}
    </div>
  );
}
