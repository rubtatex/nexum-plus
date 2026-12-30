<script setup lang="ts">
import type { Refusal } from '../../devices/access.ts';
import AvailabilityMark from '../device/AvailabilityMark.vue';
import RefusalMark from '../device/RefusalMark.vue';

/** Names a device in a card that shows only some of it. */
defineProps<{
  id: string;
  name: string;
  available: boolean;
  refused?: Refusal | undefined;
  /** It is the title of the card, which has no other. */
  main: boolean;
}>();
</script>

<template>
  <div class="heading">
    <component :is="main ? 'h2' : 'h3'" class="name" :class="{ 'name--main': main }">
      <router-link :to="{ name: 'device', params: { id } }" class="link">{{ name }}</router-link>
    </component>
    <RefusalMark v-if="refused" :refusal="refused" />
    <AvailabilityMark :available="available" class="mark" />
  </div>
</template>

<style scoped>
.heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 12px;
}

.name {
  min-width: 0;
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.name--main {
  font-size: 17px;
}

.link {
  color: inherit;
  text-decoration: none;
}

.link:hover {
  text-decoration: underline;
}

.mark {
  margin-left: auto;
}
</style>
