'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import styles from './site-footer.module.css'

export function SiteFooter() {
  const pathname = usePathname()

  // Keep game lobby and in-room canvas completely clear of the site footer.
  if (
    pathname === '/jogo' ||
    pathname?.startsWith('/jogo/') ||
    pathname === '/mural' ||
    pathname?.startsWith('/mural/')
  ) {
    return null
  }

  return (
    <footer className={styles.footer} id="ponto-de-partida">
      <div className={styles.inner}>
        <p>
          <Link className={styles.link} href="/sobre/">
            Pesquisa, autoria e colaboração por 7 participantes.
          </Link>
        </p>
        <p className={styles.course}>
          UFBA <span>·</span> MATA68 <span>·</span> 2026.2
        </p>
      </div>
    </footer>
  )
}
