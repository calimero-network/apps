import React from 'react';
import styled from 'styled-components';
import { tokens as t } from '../theme';
import { formatDay, isOverdue } from '../utils/due';

/** The day an issue is due, red once it has passed and the issue is not done. */
export default function DueBadge({ due, status }: { due: string | null; status: string }): React.ReactElement | null {
  if (!due) return null;
  const late = isOverdue(due, status);
  return (
    <Badge $late={late} data-testid="due" title={late ? 'Overdue' : 'Due'}>
      {late ? 'Overdue ' : ''}{formatDay(due)}
    </Badge>
  );
}

const Badge = styled.span<{ $late: boolean }>`
  flex: 0 0 auto; white-space: nowrap; font-size: 11.5px; font-weight: 600; font-variant-numeric: tabular-nums;
  padding: 2px 8px; border-radius: ${t.radiusPill};
  color: ${({ $late }) => ($late ? t.color.danger : t.color.text2)};
  background: ${({ $late }) => ($late ? t.color.badBg : t.color.raised2)};
`;
