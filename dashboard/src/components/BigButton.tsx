import { colors, fonts } from '../styles/theme'

/** A big touch button for the full-screen panels (tapped on a tablet mid-race). */
export default function BigButton({ onClick, children, style, disabled, color = colors.primary }: {
  onClick: () => void; children: React.ReactNode; style?: React.CSSProperties; disabled?: boolean; color?: string
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        minHeight: 84,
        padding: '10px 24px',
        background: `${color}26`,
        border: `3px solid ${color}`,
        borderRadius: 8,
        color,
        fontFamily: fonts.heading,
        fontSize: 38,
        letterSpacing: 2,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.4 : 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 14,
        ...style,
      }}
    >
      {children}
    </button>
  )
}
