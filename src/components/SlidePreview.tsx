import { memo } from 'react';
import type {
  PreviewParagraph,
  PreviewShape,
  PreviewTableShape,
  PreviewTextShape,
  SlidePreview,
} from '../lib/types.ts';
import { fontSizeFraction } from '../lib/pptx/preview.ts';

interface SlidePreviewCanvasProps {
  preview: SlidePreview;
}

const pct = (value: number, total: number) => `${(value / total) * 100}%`;

/**
 * Scales the geometry captured at import into the thumbnail box. Text uses
 * container query units so it keeps its size relative to the slide.
 */
export const SlidePreviewCanvas = memo(function SlidePreviewCanvas({
  preview,
}: SlidePreviewCanvasProps) {
  return (
    <span
      className="preview"
      style={{ aspectRatio: `${preview.width} / ${preview.height}`, background: preview.background }}
    >
      {preview.shapes.map((shape, index) => (
        <Shape shape={shape} preview={preview} key={index} />
      ))}
    </span>
  );
});

function Shape({ shape, preview }: { shape: PreviewShape; preview: SlidePreview }) {
  const box = {
    left: pct(shape.x, preview.width),
    top: pct(shape.y, preview.height),
    width: pct(shape.width, preview.width),
    height: pct(shape.height, preview.height),
  };

  if (shape.kind === 'image') {
    return (
      <img
        className="preview__image"
        src={shape.src}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        style={box}
      />
    );
  }

  if (shape.kind === 'table') {
    return <Table shape={shape} box={box} />;
  }

  if (shape.kind === 'text') {
    return <Text shape={shape} preview={preview} box={box} />;
  }

  return (
    <span
      className="preview__box"
      style={{
        ...box,
        background: shape.fill,
        border: shape.lineColor
          ? `${Math.max(1, ((shape.lineWidth ?? 12700) / preview.width) * 100)}cqw solid ${shape.lineColor}`
          : undefined,
        borderRadius: shape.shape === 'ellipse' ? '50%' : shape.radius ? `${shape.radius * 100}%` : undefined,
      }}
    />
  );
}

function Text({
  shape,
  preview,
  box,
}: {
  shape: PreviewTextShape;
  preview: SlidePreview;
  box: Record<string, string>;
}) {
  const inset = shape.padding ?? { left: 0, top: 0, right: 0, bottom: 0 };
  return (
    <span
      className="preview__text"
      style={{
        ...box,
        background: shape.fill,
        paddingTop: pct(inset.top, preview.height),
        paddingBottom: pct(inset.bottom, preview.height),
        paddingLeft: pct(inset.left, preview.width),
        paddingRight: pct(inset.right, preview.width),
        justifyContent:
          shape.anchor === 'middle' ? 'center' : shape.anchor === 'bottom' ? 'flex-end' : 'flex-start',
      }}
    >
      {shape.paragraphs.map((paragraph, index) => (
        <Paragraph paragraph={paragraph} preview={preview} key={index} />
      ))}
    </span>
  );
}

function Paragraph({ paragraph, preview }: { paragraph: PreviewParagraph; preview: SlidePreview }) {
  if (paragraph.runs.length === 0) {
    return <span className="preview__p preview__p--blank" />;
  }
  return (
    <span
      className="preview__p"
      style={{
        textAlign: paragraph.align,
        marginLeft: `${(paragraph.level ?? 0) * 3}cqw`,
        marginTop:
          paragraph.spaceBefore === undefined
            ? undefined
            : `${fontSizeFraction(paragraph.spaceBefore, preview.width) * 100}cqw`,
      }}
    >
      {paragraph.bullet ? <span className="preview__bullet">{paragraph.bullet}</span> : null}
      {paragraph.runs.map((run, index) =>
        run.text === '\n' ? (
          <br key={index} />
        ) : (
          <span
            key={index}
            style={{
              fontSize: `${fontSizeFraction(run.size, preview.width) * 100}cqw`,
              fontWeight: run.bold ? 700 : 400,
              fontStyle: run.italic ? 'italic' : 'normal',
              textDecoration: run.underline ? 'underline' : 'none',
              color: run.color,
            }}
          >
            {run.text}
          </span>
        ),
      )}
    </span>
  );
}

function Table({
  shape,
  box,
}: {
  shape: PreviewTableShape;
  box: Record<string, string>;
}) {
  const totalWidth = shape.columnWidths.reduce((sum, width) => sum + width, 0) || 1;
  const totalHeight = shape.rowHeights.reduce((sum, height) => sum + height, 0) || 1;
  return (
    <span className="preview__table" style={box}>
      {shape.rows.map((cells, rowIndex) => (
        <span
          className="preview__tr"
          key={rowIndex}
          style={{ height: pct(shape.rowHeights[rowIndex] ?? 1, totalHeight) }}
        >
          {cells.map((text, cellIndex) => (
            <span
              className="preview__td"
              key={cellIndex}
              style={{ width: pct(shape.columnWidths[cellIndex] ?? 1, totalWidth) }}
            >
              {text}
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}
