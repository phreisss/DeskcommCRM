"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

/** O valor do Select para "o mesmo da conversa" (o Radix não aceita valor vazio). */
const DA_CONVERSA = "da-conversa";

export interface NumeroOferecido {
  id: string;
  nome: string;
}

/**
 * "Número que envia o resumo ao corretor" — só o gestor vê (M06). O padrão é o
 * número em que o cliente falou com a Lia; a imobiliária com um segundo número
 * só de avisos escolhe ele aqui. Grava no mesmo clique, como o interruptor ao lado.
 */
export function NumeroDoResumo({ numeros, atual }: { numeros: NumeroOferecido[]; atual: string | null }) {
  const t = useT();
  const router = useRouter();
  const [valor, setValor] = React.useState(atual ?? DA_CONVERSA);
  const [salvando, setSalvando] = React.useState(false);

  async function mudar(novo: string) {
    const anterior = valor;
    setValor(novo);
    setSalvando(true);
    try {
      await apiClient.put("/api/v1/imoveis/configuracao", {
        canal_do_resumo_id: novo === DA_CONVERSA ? null : novo,
      });
      toast.success(
        novo === DA_CONVERSA
          ? t("O resumo sai pelo mesmo número da conversa")
          : `${t("O resumo sai pelo número")} ${numeros.find((n) => n.id === novo)?.nome ?? ""}`.trim(),
      );
      router.refresh();
    } catch (e) {
      setValor(anterior);
      showApiError(e);
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-border px-4 py-3">
      <div className="min-w-0 max-w-prose">
        <label htmlFor="numero-do-resumo" className="text-sm font-medium">
          {t("Número que envia o resumo ao corretor")}
        </label>
        <p className="mt-0.5 text-xs text-text-muted">
          {t("Quando a Lia passa um cliente adiante, o corretor recebe no WhatsApp dele um resumo do atendimento.")}
        </p>
      </div>
      <Select value={valor} onValueChange={(v) => void mudar(v)} disabled={salvando}>
        <SelectTrigger id="numero-do-resumo" className="w-full sm:w-72" data-testid="numero-do-resumo">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DA_CONVERSA}>{t("O mesmo da conversa")}</SelectItem>
          {numeros.map((n) => (
            <SelectItem key={n.id} value={n.id}>
              {n.nome}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
