import { useCallback, useState } from "react";
import type { FormActionView, FormAnswerView, FormSchemaView } from "../../types/index.js";
import type { SelectItem } from "../components.js";
import type { PickOptions } from "../../commands/types.js";

export interface AskedForm {
  message: string;
  requestedSchema: FormSchemaView;
  buttons?: readonly FormActionView[];
}

export type OverlayLayer =
  | {
      kind: "picker";
      title: string;
      items: SelectItem<string>[];
      /** 打开时光标先压在哪一行（按 `value` 认）；没有就是第 0 行 */
      initialValue?: string;
      resolve: (value: string | null) => void;
    }
  | {
      kind: "form";
      title: string;
      schema: FormSchemaView;
      buttons?: readonly FormActionView[];
      resolve: (answer: FormAnswerView) => void;
    }
  | {
      kind: "detail";
      title: string;
      lines: readonly string[];
      resolve: () => void;
    };

export interface ChatOverlays {
  top: OverlayLayer | null;
  pushPicker: (
    title: string,
    items: SelectItem<string>[],
    options?: PickOptions,
  ) => Promise<string | null>;
  pushForm: (request: AskedForm) => Promise<FormAnswerView>;
  pushDetail: (title: string, lines: readonly string[]) => Promise<void>;
  answerPicker: (value: string | null) => void;
  answerForm: (answer: FormAnswerView) => void;
  closeDetail: () => void;
}

export function useChatOverlays(): ChatOverlays {
  const [layers, setLayers] = useState<readonly OverlayLayer[]>([]);

  const push = useCallback(
    <T>(build: (resolve: (value: T) => void) => OverlayLayer): Promise<T> =>
      new Promise<T>((resolve) => {
        setLayers((current) => [...current, build(resolve)]);
      }),
    [],
  );

  const pushPicker = useCallback(
    (title: string, items: SelectItem<string>[], options?: PickOptions) =>
      push<string | null>((resolve) => ({
        kind: "picker",
        title,
        items,
        ...(options?.initialValue === undefined ? {} : { initialValue: options.initialValue }),
        resolve,
      })),
    [push],
  );

  const pushForm = useCallback(
    (request: AskedForm) =>
      push<FormAnswerView>((resolve) => ({
        kind: "form",
        title: request.message,
        schema: request.requestedSchema,
        ...(request.buttons === undefined ? {} : { buttons: request.buttons }),
        resolve,
      })),
    [push],
  );

  const pushDetail = useCallback(
    (title: string, lines: readonly string[]) =>
      push<void>((resolve) => ({ kind: "detail", title, lines, resolve })),
    [push],
  );

  const answerPicker = useCallback((value: string | null) => {
    setLayers((current) => {
      const top = current[current.length - 1];
      if (top?.kind !== "picker") return current;
      top.resolve(value);
      return current.slice(0, -1);
    });
  }, []);

  const answerForm = useCallback((answer: FormAnswerView) => {
    setLayers((current) => {
      const top = current[current.length - 1];
      if (top?.kind !== "form") return current;
      top.resolve(answer);
      return current.slice(0, -1);
    });
  }, []);

  const closeDetail = useCallback(() => {
    setLayers((current) => {
      const top = current[current.length - 1];
      if (top?.kind !== "detail") return current;
      top.resolve();
      return current.slice(0, -1);
    });
  }, []);

  return {
    top: layers[layers.length - 1] ?? null,
    pushPicker,
    pushForm,
    pushDetail,
    answerPicker,
    answerForm,
    closeDetail,
  };
}
