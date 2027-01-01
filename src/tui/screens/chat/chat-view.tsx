import { Box, Text, type DOMElement } from "ink";
import type { RefObject } from "react";
import { theme } from "../../../theme.js";
import { t } from "../../../i18n/index.js";
import {
  AnimationClock,
  AsyncTasksLine,
  BottomMenu,
  InboxArea,
  PastedImagesBar,
  StatusBar,
} from "../../components.js";
import { CHAT_INPUT_BAR_WIDTH, CHAT_INPUT_PADDING_X } from "../../layout-constants.js";
import { clipCells } from "../../text.js";
import { TRANSCRIPT_GAP_LINES } from "../layout.js";
import { chatInputInnerWidth, chatInputRowWidth } from "../input.js";
import { LineView } from "../render.js";
import { CursorAnchor, CursorInputRow } from "../input-row.js";
import { NoticeBar } from "../notice-bar.js";
import { DetailOverlay, FormOverlay, PickerOverlay } from "../overlays.js";
import type { ChatViewState } from "./use-chat-controller.js";

export function ChatView({ view }: { view: ChatViewState }) {
  const c = view;
  return (
    <AnimationClock.Provider value={c.tick}>
      <Box flexDirection="column" width={c.cols} height={c.frameRows} overflowY="hidden">
        <Box flexDirection="column" width={c.cols} paddingX={2} height={c.frameRows}>
          <TranscriptArea
            boxRef={c.transcriptBoxRef}
            lines={c.layout.lines}
            showWelcome={c.showWelcome}
            dim={c.overlayOpen}
          />

          {TRANSCRIPT_GAP_LINES > 0 ? <Box height={TRANSCRIPT_GAP_LINES} /> : null}

          <ComposerArea controller={c} />
        </Box>

        {!c.overlayOpen && c.menuWant > 0 ? <MenuArea controller={c} /> : null}
        {c.overlay === null ? null : <OverlayArea controller={c} />}
      </Box>
    </AnimationClock.Provider>
  );
}

function TranscriptArea({
  boxRef,
  lines,
  showWelcome,
  dim,
}: {
  boxRef: RefObject<DOMElement | null>;
  lines: ChatViewState["layout"]["lines"];
  showWelcome: boolean;
  dim: boolean;
}) {
  return (
    <Box
      ref={boxRef}
      flexDirection="column"
      flexGrow={1}
      flexShrink={1}
      minHeight={0}
      overflowY="hidden"
      justifyContent={showWelcome ? "center" : undefined}
    >
      {lines.map((line) => (
        <LineView key={line.key} line={line} dim={dim} />
      ))}
    </Box>
  );
}

function ComposerArea({ controller: c }: { controller: ChatViewState }) {
  return (
    <Box ref={c.bottomBoxRef} flexDirection="column" flexShrink={0}>
      <NoticeBar lines={c.noticeLinesShown} columns={c.cols} dim={c.overlayOpen} />

      {c.attachmentCount > 0 ? (
        <PastedImagesBar count={c.attachmentCount} dim={c.overlayOpen} />
      ) : null}

      <InboxArea items={c.inboxItems} columns={c.cols} dim={c.overlayOpen} />

      <AsyncTasksLine tasks={c.asyncTasks} columns={c.cols} dim={c.overlayOpen} />

      <InputArea controller={c} />
    </Box>
  );
}

function InputArea({ controller: c }: { controller: ChatViewState }) {
  return (
    <Box ref={c.footBoxRef} flexDirection="column">
      <Box flexDirection="row" width={chatInputRowWidth(c.cols)}>
        <Box width={CHAT_INPUT_BAR_WIDTH} flexShrink={0} backgroundColor={c.promptTone} />
        <Box
          flexDirection="column"
          width={chatInputInnerWidth(c.cols)}
          paddingLeft={CHAT_INPUT_PADDING_X}
          paddingRight={CHAT_INPUT_PADDING_X}
          paddingTop={1}
          paddingBottom={1}
          backgroundColor={theme.surface}
        >
          {c.shownRows.map((row, i) => {
            if (c.isPlaceholder) {
              const placeholderRow = (
                <Text dimColor={c.overlayOpen}>
                  <Text color={theme.dim} dimColor={c.overlayOpen}>
                    {clipCells(row.text, c.inputWidth)}
                  </Text>
                </Text>
              );
              return i === c.shownCursorIndex ? (
                <CursorAnchor key={i} onMeasure={c.onCursorMeasure}>
                  {placeholderRow}
                </CursorAnchor>
              ) : (
                <Box key={i} flexShrink={0}>
                  {placeholderRow}
                </Box>
              );
            }
            if (i === c.shownCursorIndex) {
              return (
                <CursorInputRow
                  key={i}
                  tone={c.promptTone}
                  dim={c.overlayOpen}
                  before={row.before ?? ""}
                  at={row.at ?? " "}
                  after={row.after ?? ""}
                  onMeasure={c.onCursorMeasure}
                />
              );
            }
            return (
              <Text key={i} color={theme.assistant} dimColor={c.overlayOpen}>
                {clipCells(row.text, c.inputWidth)}
              </Text>
            );
          })}
          <StatusBar blocks={c.metaBlocks} columns={c.metaColumns} dim={c.overlayOpen} inset={0} />
        </Box>
      </Box>

      {c.hintPadLines > 0 ? <Box height={1} /> : null}
      {c.hintLines.map((line, i) => (
        <Box key={i} paddingX={1}>
          <Text color={theme.dim} wrap="truncate" dimColor={c.overlayOpen}>
            {line}
          </Text>
        </Box>
      ))}
    </Box>
  );
}

function MenuArea({ controller: c }: { controller: ChatViewState }) {
  return (
    <Box position="absolute" left={2} bottom={c.chrome.foot}>
      <BottomMenu
        items={c.menuItems}
        selected={c.menuIndex}
        maxRows={c.menuCapacity}
        columns={c.cols}
        tone={c.promptTone}
        topLine={c.scanningFiles ? t("mention.scanning") : undefined}
      />
    </Box>
  );
}

function OverlayArea({ controller: c }: { controller: ChatViewState }) {
  const overlay = c.overlay;
  if (overlay === null) return null;
  const content =
    overlay.kind === "picker" ? (
      <PickerOverlay
        title={overlay.state.title}
        items={overlay.state.items}
        columns={c.cols}
        maxRows={c.pickerRows}
        initialValue={overlay.state.initialValue}
        onPick={c.answerPicker}
      />
    ) : overlay.kind === "form" ? (
      <FormOverlay
        title={overlay.state.title}
        schema={overlay.state.schema}
        columns={c.cols}
        maxRows={c.pickerRows}
        buttons={overlay.state.buttons}
        onAnswer={c.answerForm}
      />
    ) : (
      <DetailOverlay
        title={overlay.state.title}
        lines={overlay.lines}
        columns={c.cols}
        maxRows={c.pickerRows}
        onClose={c.closeDetail}
      />
    );
  return (
    <Box
      position="absolute"
      top={0}
      left={0}
      width={c.cols}
      height={c.frameRows}
      alignItems="center"
      justifyContent="center"
    >
      {content}
    </Box>
  );
}
