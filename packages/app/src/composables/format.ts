import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

/** Formatters that follow the chosen language. */
export function useFormat() {
  const { locale } = useI18n();
  const number = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }));
  const dateTime = computed(
    () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }),
  );

  const date = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' }));

  const day = computed(() => new Intl.DateTimeFormat(locale.value, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));

  const shortDay = computed(() => new Intl.DateTimeFormat(locale.value, { day: 'numeric', month: 'short' }));

  const time = computed(() => new Intl.DateTimeFormat(locale.value, { timeStyle: 'medium' }));

  const hour = computed(() => new Intl.DateTimeFormat(locale.value, { timeStyle: 'short' }));

  /** With a no-break space before the unit, and as many decimals as given when they matter. */
  function quantity(value: number, unit?: string, decimals?: number): string {
    const digits = decimals === undefined ? { maximumFractionDigits: 2 } : fixed(decimals);
    const text = new Intl.NumberFormat(locale.value, digits).format(value);
    return unit ? `${text}\u00A0${unit}` : text;
  }

  return {
    quantity,
    percent: (value: number) => `${number.value.format(value)} %`,
    bytes: (value: number) => {
      const power = value >= 1024 ** 3 ? 3 : value >= 1024 ** 2 ? 2 : 1;
      return `${number.value.format(value / 1024 ** power)} ${['KiB', 'MiB', 'GiB'][power - 1]!}`;
    },
    dateTime: (value: string) => dateTime.value.format(new Date(value)),
    /** Of a moment of the day, to the second. */
    time: (value: string) => time.value.format(new Date(value)),
    /** Of a moment soon, to the minute. */
    hour: (value: string) => hour.value.format(new Date(value)),
    /** Of a whole day, with its name. */
    day: (value: string) => day.value.format(new Date(value)),
    shortDay: (value: string) => shortDay.value.format(new Date(value)),
    date: (value: string) => date.value.format(new Date(value)),
    duration: (seconds: number) => {
      const units = [
        [Math.floor(seconds / 86_400), 'd'],
        [Math.floor(seconds / 3_600) % 24, 'h'],
        [Math.floor(seconds / 60) % 60, 'min'],
        [Math.floor(seconds) % 60, 's'],
      ] as const;
      const first = units.findIndex(([value]) => value > 0);
      return units
        .slice(first === -1 ? 3 : first)
        .map(([value, unit]) => `${value} ${unit}`)
        .join(' ');
    },
  };
}

function fixed(decimals: number): Intl.NumberFormatOptions {
  return { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
}
