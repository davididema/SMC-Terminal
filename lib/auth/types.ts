export interface AuthActionState {
  error: string | null;
  notice?: string | null;
}

export type AuthAction = (
  state: AuthActionState,
  formData: FormData
) => Promise<AuthActionState>;
