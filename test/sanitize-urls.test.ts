import { describe, expect, it } from 'vitest'
import { sanitizeEmailHtml } from '../server/utils/sanitize'

const PNG = 'data:image/png;base64,iVBORw0KGgo='

describe('sanitizeEmailHtml with images off', () => {
  const clean = (html: string) => sanitizeEmailHtml(html, false)

  it('drops a src that points at this app', () => {
    const out = clean('<img src="/api/avatar?email=u123@tracker.example">')
    expect(out.html).not.toContain('/api/avatar')
    expect(out.remoteContent).toBe(true)
  })

  it('drops relative and scheme-relative srcs, and ones hidden by whitespace', () => {
    for (const src of ['/api/messages/5?folder=INBOX', 'pixel.gif', '../x.png', '//tracker.example/p.gif', ' \t/x', 'https:/api/x', 'javascript:alert(1)']) {
      expect(clean(`<img src="${src}">`).html).not.toMatch(/<img[^>]*src=/)
    }
  })

  it('keeps data: and cid: images', () => {
    const out = clean(`<img src="${PNG}"><img src="cid:logo@x">`)
    expect(out.html).toContain(PNG)
    expect(out.html).toContain('cid:logo@x')
    expect(out.remoteContent).toBe(false)
  })

  it('checks every srcset candidate, data: URLs with commas included', () => {
    const out = clean(`<img srcset="/x 1x, ${PNG} 2x">`)
    expect(out.html).not.toContain('/x 1x')
    expect(out.html).toContain(`srcset="${PNG} 2x"`)
    expect(out.remoteContent).toBe(true)
    expect(clean('<img srcset="/a 1x, b.png 2x">').html).not.toContain('srcset')
  })

  it('drops background and poster that aren\'t embedded', () => {
    expect(clean('<table background="/x"><tr><td>a</td></tr></table>').html).not.toContain('background=')
    expect(clean('<video poster="/x"></video>').html).not.toContain('poster=')
  })

  it('replaces CSS urls that aren\'t data: in style attributes', () => {
    const out = clean('<div style="background:url(/x)">a</div>')
    expect(out.html).not.toContain('/x')
    expect(out.html).toContain('background:none')
    expect(out.remoteContent).toBe(true)
    expect(clean(`<div style="background:url('${PNG}')">a</div>`).html).toContain(PNG)
  })

  it('replaces relative urls in <style>, also with escapes and image-set', () => {
    const html = clean(`<style>.a{background:url('relative.png')}.b{background:u\\72l(/y)}.c{background:image-set("/z.png" 1x)}.d{background:url(${PNG})}</style><p>a</p>`).html
    expect(html).not.toContain('relative.png')
    expect(html).not.toContain('/y')
    expect(html).not.toContain('/z.png')
    expect(html).toContain(PNG)
  })
})

describe('sanitizeEmailHtml with images on', () => {
  const clean = (html: string) => sanitizeEmailHtml(html, true)

  it('keeps remote images but still drops ones that point at this app', () => {
    const out = clean('<img src="https://cdn.example/a.png"><img src="/api/avatar?email=a@b.c"><div style="background:url(/x)">a</div>')
    expect(out.html).toContain('https://cdn.example/a.png')
    expect(out.html).not.toContain('/api/avatar')
    expect(out.html).not.toContain('url(/x)')
    expect(out.remoteContent).toBe(false)
  })
})
