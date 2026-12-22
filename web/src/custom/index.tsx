import type { ComponentType } from 'react'
import { screenTitle } from '../../../shared/screens.ts'
import * as Work from './work.tsx'
import * as Admin from './admin.tsx'
import * as Money from './money.tsx'
import * as Talk from './talk.tsx'
import { Dashboard } from './dashboard.tsx'
import { Oops } from '../ui.tsx'

export interface P { screen: string; title: string; mode: string; id?: string }
const ALL = { Dashboard, ...Work, ...Admin, ...Money, ...Talk } as unknown as Record<string, ComponentType<P>>
export default function Custom({ name, screen = '', mode = '', id }: { name: string; screen?: string; mode?: string; id?: string }) { const X = ALL[name]; return X ? <X screen={screen} title={screenTitle(screen)} mode={mode} id={id} /> : <Oops e={{ message: 'This screen is missing' }} /> }
export const names = Object.keys(ALL)
