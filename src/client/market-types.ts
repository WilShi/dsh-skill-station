import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'

export type MarketTranslate = PropsLocale<'skillStation'>['t']

export type MarketInstallState = {
  readonly phase: 'loading' | 'success' | 'error'
  readonly message: string
}
