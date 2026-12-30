<script setup lang="ts">
import type { Capability, Scalar } from '@nexumplus/core/api-types';
import type { CardContext } from '@nexumplus/sdk/card';
import { computed, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useCardCommands } from '../../cards/commands.ts';
import { useCardContext } from '../../cards/context.ts';
import { useCardHost } from '../../cards/host.ts';
import { useErrorText } from '../../composables/action.ts';
import { useAsk } from '../../composables/ask.ts';
import { useDevicePanel } from '../../composables/device-panel.ts';
import { useQuestion } from '../../composables/question.ts';
import { useTranslationsStore } from '../../stores/translations.ts';
import ConfirmDialog from '../ConfirmDialog.vue';
import DeviceCard from '../device/DeviceCard.vue';
import DeviceFrame from '../device/DeviceFrame.vue';

/** A card drawn by JavaScript of an integration, in the frame of its device. When it fails, the plain card. */
const props = defineProps<{
  id: string;
  /** The address of its module. Give it as a key too: it must not change. */
  module: string;
  config: CardContext['config'] | undefined;
}>();

const { locale } = useI18n();
const translations = useTranslationsStore();
const errorText = useErrorText();
const ask = useQuestion();
const panel = useDevicePanel(props.id);

const blocked = (key: string) => {
  const access = panel.accessTo(key);
  return panel.blockedBy ?? (access ? (access.refusal ?? undefined) : 'forbidden');
};

// --- What is asked before a critical command

const critical = useAsk<{ capability: Capability; value: Scalar }>();
const words = computed(() => critical.subject && ask(critical.subject.capability, critical.subject.value));
watch(
  () => critical.isOpen && critical.subject && blocked(critical.subject.capability.key) !== undefined,
  (isLost) => isLost && (critical.isOpen = false),
);

// ---

const read = (name: string): Scalar => panel.state?.[name] ?? null;
const send = useCardCommands({
  capability: (key) => panel.description?.capabilities.find((capability) => capability.key === key),
  blocked,
  value: (key) => read(`capability.${key}`),
  maxRise: (key) => {
    const rise = read(`limit.${key}.maxRise`);
    return typeof rise === 'number' ? rise : null;
  },
  send: (...command) => panel.send(...command),
  confirm: (capability, value) => critical.ask({ capability, value }),
  errorText,
});

const integration = computed(() => panel.description?.integration ?? '');
const translate = computed(() => {
  const translator = translations.of(integration.value);
  return (english: string) => translator.text(english);
});

const context = useCardContext({
  device: () => panel.description,
  state: () => panel.state,
  accessTo: (key) => panel.accessTo(key),
  config: () => props.config,
  language: () => locale.value,
  translate: () => translate.value,
  send,
});
const place = useTemplateRef<HTMLElement>('place');
const { failed } = useCardHost({ module: props.module, context: () => context.value, place });
</script>

<template>
  <DeviceCard v-if="failed" :id="id" linked />
  <DeviceFrame v-else :panel="panel" linked>
    <div ref="place" class="place" :class="{ 'place--inert': panel.disabled }" :inert="panel.disabled" />
    <ConfirmDialog
      v-if="words"
      v-model="critical.isOpen"
      :title="words.title"
      :confirm-label="words.button"
      :action="critical.confirm"
      reversible
    />
  </DeviceFrame>
</template>

<style scoped>
.place {
  min-width: 0;
}

.place--inert {
  opacity: 0.6;
}
</style>
