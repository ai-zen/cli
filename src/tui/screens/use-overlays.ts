import { useCallback, useState } from "react";
import type { FormActionView, FormAnswerView, FormSchemaView } from "../../types/index.js";
import type { SelectItem } from "../components.js";
import type { PickOptions } from "../../commands/types.js";
import { singleEnumChoice } from "./form-fields.js";

interface AskedForm {
  message: string;
  requestedSchema: FormSchemaView;
  buttons?: readonly FormActionView[];
}

type OverlayLayer =
  | {
      kind: "picker";
      title: string;
      items: SelectItem<string>[];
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

interface ChatOverlays {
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
        initialValue: options?.initialValue,
        resolve,
      })),
    [push],
  );

  const pushForm = useCallback(
    (request: AskedForm) =>
      push<FormAnswerView>((resolve) => {
        const choice =
          request.buttons !== undefined && request.buttons.length === 0
            ? singleEnumChoice(request.requestedSchema)
            : undefined;
        if (choice !== undefined) {
          return {
            kind: "picker",
            title: request.message,
            items: choice.items,
            initialValue: choice.initialValue,
            resolve: (value) =>
              resolve(
                value === null
                  ? { action: "cancel" }
                  : { action: "accept", content: { [choice.name]: value } },
              ),
          };
        }
        return {
          kind: "form",
          title: request.message,
          schema: request.requestedSchema,
          buttons: request.buttons,
          resolve,
        };
      }),
    [push],
  );

  const pushDetail = useCallback(
    (title: string, lines: readonly string[]) =>
      push<void>((resolve) => ({ kind: "detail", title, lines, resolve })),
    [push],
  );

  const settle = useCallback(
    <K extends OverlayLayer["kind"]>(
      kind: K,
      handle: (layer: Extract<OverlayLayer, { kind: K }>) => void,
    ) => {
      setLayers((current) => {
        const top = current[current.length - 1];
        if (top?.kind !== kind) return current;
        handle(top as Extract<OverlayLayer, { kind: K }>);
        return current.slice(0, -1);
      });
    },
    [],
  );

  const answerPicker = useCallback(
    (value: string | null) => settle("picker", (top) => top.resolve(value)),
    [settle],
  );

  const answerForm = useCallback(
    (answer: FormAnswerView) => settle("form", (top) => top.resolve(answer)),
    [settle],
  );

  const closeDetail = useCallback(() => settle("detail", (top) => top.resolve()), [settle]);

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
