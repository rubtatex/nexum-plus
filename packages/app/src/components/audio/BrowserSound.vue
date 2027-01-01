<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useRules } from '../../composables/rules.ts';
import { useSoundStore } from '../../stores/sound.ts';
import LabeledField from '../LabeledField.vue';

/** This browser as an output: whether it is one, and its name. */
const { t } = useI18n();
const rules = useRules();
const sound = useSoundStore();

const name = ref(sound.name);
const valid = ref(false);
watch(
  () => sound.name,
  (next) => (name.value = next),
);
const { busy, error, run } = useAction();
const rename = () => valid.value && run(() => sound.rename(name.value.trim()));
</script>

<template>
  <v-card class="card">
    <h2 class="card-title">{{ t('audio.browser') }}</h2>
    <div class="row">
      <span>{{ t('audio.sound') }}</span>
      <v-switch
        :model-value="sound.isOn"
        :aria-label="t('audio.sound')"
        color="primary"
        class="flex-grow-0"
        hide-details
        @update:model-value="sound.set(!sound.isOn)"
      />
    </div>
    <v-form v-model="valid" class="form" @submit.prevent="rename">
      <LabeledField v-slot="{ id }" :label="t('fields.name')">
        <div class="rename">
          <v-text-field :id="id" v-model="name" :rules="[rules.required]" maxlength="64" autocomplete="off" />
          <v-btn type="submit" :disabled="name.trim() === sound.name" :loading="busy" height="48">{{ t('device.rename') }}</v-btn>
        </div>
      </LabeledField>
    </v-form>
    <v-alert v-if="error" type="error" :text="error" />
  </v-card>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.form,
.row {
  max-width: 440px;
}

.rename {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
</style>
