import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, PropsWithChildren } from 'react';
import SetKeyDialog from '../SetKeyDialog';

const mockSaveUserKey = jest.fn();

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useUserKey: () => ({
    getExpiry: () => 'never',
    saveUserKey: mockSaveUserKey,
  }),
}));

jest.mock('librechat-data-provider/react-query', () => ({
  useRevokeUserKeyMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useRevokeAllUserKeysMutation: () => ({ mutate: jest.fn(), isLoading: false }),
}));

jest.mock('@librechat/client', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const Pass = ({ children }: PropsWithChildren) => <>{children}</>;
  const Input = ReactActual.forwardRef<
    HTMLInputElement,
    InputHTMLAttributes<HTMLInputElement> & { controlsOnHover?: boolean }
  >(({ controlsOnHover: _controlsOnHover, ...props }, ref) => <input ref={ref} {...props} />);

  return {
    Button: ({ children, onClick, disabled }: ButtonHTMLAttributes<HTMLButtonElement>) => (
      <button type="button" onClick={onClick} disabled={disabled}>
        {children}
      </button>
    ),
    Dropdown: ({ label }: { label: string }) => <div>{label}</div>,
    Input,
    Label: ({ children, htmlFor }: PropsWithChildren<{ htmlFor?: string }>) => (
      <label htmlFor={htmlFor}>{children}</label>
    ),
    OGDialog: Pass,
    OGDialogContent: Pass,
    OGDialogFooter: Pass,
    OGDialogHeader: Pass,
    OGDialogTitle: Pass,
    OGDialogTrigger: Pass,
    SecretInput: Input,
    Spinner: () => null,
    useToastContext: () => ({ showToast: jest.fn() }),
  };
});

describe('SetKeyDialog', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('hides expiration controls', () => {
    render(<SetKeyDialog open={true} onOpenChange={jest.fn()} endpoint="anthropic" />);

    expect(screen.queryByText(/Expires/)).not.toBeInTheDocument();
  });

  it('saves a permanent key', () => {
    render(<SetKeyDialog open={true} onOpenChange={jest.fn()} endpoint="anthropic" />);

    fireEvent.change(screen.getByTestId('input-anthropic'), {
      target: { value: 'sk-user-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_submit' }));

    expect(mockSaveUserKey).toHaveBeenCalledWith('sk-user-key', null);
  });
});
