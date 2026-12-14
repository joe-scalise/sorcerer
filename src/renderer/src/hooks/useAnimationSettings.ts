import { useEffect } from 'react'
import { create } from 'zustand'
import { getApi } from '../api/client'
import { useToastStore } from '../stores/useToastStore'

type EmptyAnimation = 'ascii' | 'particles' | 'off'
interface AnimationSettings {
  emptyAnimation: EmptyAnimation
  particlesEnabled: boolean
  particleIntensity: number
}

export function readAnimationSettings(empty: string | undefined, enabled: string | undefined, intensity: string | undefined): AnimationSettings {
  // Before the empty window had its own preference, one switch disabled both effects.
  const legacyDefault = enabled === 'false' ? 'off' : 'ascii'
  return {
    emptyAnimation: empty === 'ascii' || empty === 'particles' || empty === 'off' ? empty : legacyDefault,
    particlesEnabled: enabled !== 'false',
    particleIntensity: Math.min(1, Math.max(0.1, Number(intensity) || 0.5))
  }
}

const useSettings = create<AnimationSettings>(() => ({
  emptyAnimation: 'off', particlesEnabled: false, particleIntensity: 0.5
}))

let loading: Promise<void> | undefined
const changed = new Set<keyof AnimationSettings>()

function load() {
  const { settings } = getApi()
  loading ??= Promise.all(['emptyAnimation', 'particlesEnabled', 'particleIntensity'].map(key => settings.get(key)))
    .then(([empty, enabled, intensity]) => {
      const initial = readAnimationSettings(empty, enabled, intensity)
      // A late read must never overwrite an edit from the open Appearance tab.
      changed.forEach(key => Object.assign(initial, { [key]: useSettings.getState()[key] }))
      useSettings.setState(initial)
    })
    .catch(() => { loading = undefined })
}

export function useAnimationSettings() {
  const settings = useSettings()
  useEffect(load, [])
  return settings
}

export function saveAnimationSetting<K extends keyof AnimationSettings>(key: K, value: AnimationSettings[K]) {
  const { settings } = getApi()
  const previous = useSettings.getState()
  changed.add(key)
  useSettings.setState({ [key]: value })
  const save = (name: keyof AnimationSettings, next: string | number | boolean) => {
    void settings.set(name, String(next)).catch(() => {
      if (useSettings.getState()[name] !== next) return
      useSettings.setState({ [name]: previous[name] })
      useToastStore.getState().addToast('Could not save animation preferences.', 'error')
    })
  }
  // Pin the previous empty-window choice when changing the old shared switch.
  if (key === 'particlesEnabled') save('emptyAnimation', previous.emptyAnimation)
  save(key, value)
}
