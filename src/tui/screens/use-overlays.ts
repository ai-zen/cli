// 覆盖层 —— 选择器与表单共用的一条栈
//
// 契约只有一条：调用方 `push` 一层，拿到一个 Promise，用户在栈顶答完才结算。这正是命令处理器
// 能写成 `const picked = await pick(...)` 的原因。
//
// 为什么是栈而不是「选择器一个槽、表单一个槽」：槽只待得下一层，第二张表进来就把第一张顶掉，
// 第一张的 `resolve` 再没人调 —— 那张表在宿主那边一直挂着，界面上也看不出曾经有过。栈里每一层
// 自带兑现口：后进的压在上面，答完弹出，下面那层原样浮回来。
//
// 结算只在出栈那一处完成：清状态与调 `resolve` 在同一次函数式更新里，不会读到过期状态；
// 栈空（或栈顶不是这一种）时作答是安全空操作 —— Esc 连按不会重复结算，也不会误答下面那层。
import { useCallback, useState } from "react";
import type { FormActionView, FormAnswerView, FormSchemaView } from "../../session/types.js";
import type { SelectItem } from "../components.js";

/**
 * 一张要问的表。只收面板真正用到的三格：宿主的 `FormRequestView` 结构上就是这个形状，
 * 而命令层的 `/form` 手上没有会话 id 那一套。
 */
export interface AskedForm {
  /** 标题句（宿主已按当前语言渲染好的那句，或命令自己写的一句） */
  message: string;
  requestedSchema: FormSchemaView;
  /** 面板上画哪几个按钮；不给就是三个都画 */
  buttons?: readonly FormActionView[];
}

/** 一层覆盖层：画什么、认哪个作答口 */
export type OverlayLayer =
  | {
      kind: "picker";
      title: string;
      items: SelectItem<string>[];
      resolve: (value: string | null) => void;
    }
  | {
      kind: "form";
      title: string;
      schema: FormSchemaView;
      /** 面板上画哪几个按钮（出表单方给的）；不给就是三个都画 */
      buttons?: readonly FormActionView[];
      resolve: (answer: FormAnswerView) => void;
    };

export interface ChatOverlays {
  /** 栈顶那一层：它独占上屏与键盘，也决定输入框是否失活 */
  top: OverlayLayer | null;
  /** 弹一个选择器，用户选中 / 取消后结算（取消为 `null`） */
  pushPicker: (title: string, items: SelectItem<string>[]) => Promise<string | null>;
  /** 弹一张表，用户填完 / 拒绝 / 取消后结算 */
  pushForm: (request: AskedForm) => Promise<FormAnswerView>;
  /** 选择器作答：兑现栈顶并弹出（栈顶不是选择器时为空操作） */
  answerPicker: (value: string | null) => void;
  /** 表单作答：兑现栈顶并弹出（栈顶不是表单时为空操作） */
  answerForm: (answer: FormAnswerView) => void;
}

export function useChatOverlays(): ChatOverlays {
  const [layers, setLayers] = useState<readonly OverlayLayer[]>([]);

  /**
   * 压一层，返回它的 Promise。
   *
   * `resolve` 由这一层的构造闭包捕获，所以结算点只有一个（下面两个作答函数），而这一层以后
   * 无论被谁弹掉都只结算一次。
   */
  const push = useCallback(
    <T>(build: (resolve: (value: T) => void) => OverlayLayer): Promise<T> =>
      new Promise<T>((resolve) => {
        setLayers((current) => [...current, build(resolve)]);
      }),
    [],
  );

  const pushPicker = useCallback(
    (title: string, items: SelectItem<string>[]) =>
      push<string | null>((resolve) => ({ kind: "picker", title, items, resolve })),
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

  // 两个作答口都用函数式更新而不是闭包里的 `layers`：连按两下 Esc / 两个键同一帧到达时，
  // 第二次更新仍能看到「已经被第一次弹掉」的真实栈顶。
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

  return {
    top: layers[layers.length - 1] ?? null,
    pushPicker,
    pushForm,
    answerPicker,
    answerForm,
  };
}
