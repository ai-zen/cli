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
        ...(options?.initialValue === undefined ? {} : { initialValue: options.initialValue }),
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
            ...(choice.initialValue === undefined ? {} : { initialValue: choice.initialValue }),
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
          ...(request.buttons === undefined ? {} : { buttons: request.buttons }),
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
