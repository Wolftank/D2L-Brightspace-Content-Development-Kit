import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ReplyText } from './ReplyText';

it('shows markdown as formatted text, a link as its words and address, and HTML as text', () => {
  const { container } = render(<ReplyText text={'## Plan\n\nAdd **two** questions.\n\n- First\n- Second\n\nSee the [guide](https://example.com/guide).\n\n<script>alert(1)</script>'} />);
  expect(screen.getByText('Plan')).toHaveClass('reply-heading');
  expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  expect(screen.getByText('two').tagName).toBe('STRONG');
  expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['First', 'Second']);
  expect(container).toHaveTextContent('See the guide (https://example.com/guide).');
  expect(container).toHaveTextContent('<script>alert(1)</script>');
  expect(container.querySelector('a, script')).toBeNull();
});
