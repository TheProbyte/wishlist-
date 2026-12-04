<script lang="ts">
	/** A Santa hat on a snowy tile: the small picture for a Secret Santa (the home page card). */
	let { class: cls = '' }: { class?: string } = $props();
</script>

<svg class={cls} viewBox="0 0 56 48" aria-hidden="true">
	<rect width="56" height="48" rx="12" fill="#3E8E87" />
	<g fill="#F3E7CF" opacity="0.4">
		<circle cx="8" cy="9" r="1.6" /><circle cx="19" cy="5" r="1.1" /><circle cx="49" cy="7" r="1.3" /><circle cx="5.5" cy="24" r="1.2" />
		<circle cx="52" cy="30" r="1.5" /><circle cx="28" cy="3.5" r="0.9" /><circle cx="6" cy="41" r="1.3" /><circle cx="50" cy="43" r="1.1" />
	</g>
	<g stroke="#2B1D14" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" transform="translate(28 25) scale(1.1) translate(-29.5 -25)">
		<path d="M13 35 C13 24 18 13 29 9.5 C36 7.5 42 9 45 15 C40 13.5 36.5 15.5 37 21 C37.4 26 40 30.5 43 35 Z" fill="#D2602D" />
		<path d="M16.5 30 C17 23 21 16 28 13" fill="none" stroke="#F08A5E" stroke-width="2.2" opacity="0.8" />
		<rect x="9.5" y="32" width="37" height="8.5" rx="4.25" fill="#F3E7CF" />
		<circle cx="45.5" cy="16.5" r="4.6" fill="#F3E7CF" />
	</g>
</svg>
