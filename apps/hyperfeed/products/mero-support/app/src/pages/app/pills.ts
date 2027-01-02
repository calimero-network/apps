import styled from 'styled-components';
import { tokens as t } from '../../theme';

/** The colour each status, priority and flag reads in. */
function toneColor(tone: string | undefined): string | null {
  switch (tone) {
    case 'open':
      return t.color.accentText;
    case 'pending':
      return t.color.high;
    case 'solved':
      return t.color.done;
    case 'urgent':
    case 'breach':
      return t.color.urgent;
    case 'high':
      return t.color.high;
    case 'verified':
      return t.color.done;
    case 'note':
      return t.color.high;
    default:
      return null;
  }
}

/** A small round tag: a status, a priority, a tag, a flag. */
export const Pill = styled.span<{ $tone?: string }>`
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 600;
  padding: 1px 8px;
  border-radius: 999px;
  line-height: 1.55;
  text-transform: none;
  ${({ $tone }) => {
    const c = toneColor($tone);
    return c
      ? `color: ${c}; background: color-mix(in srgb, ${c} 11%, transparent); border: 1px solid color-mix(in srgb, ${c} 24%, transparent);`
      : `color: ${t.color.text2}; background: ${t.color.raised2}; border: 1px solid ${t.color.border};`;
  }}
  &::first-letter { text-transform: uppercase; }
`;
