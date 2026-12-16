import classNames from 'classnames';
import type { ReactElement } from 'react';

const BANNER = {
  text: 'Session is joining the Interfold ecosystem',
  linkText: 'Read more',
  url: 'https://getsession.org/blog/session-is-joining-the-interfold-ecosystem',
};

export default function Banner(): ReactElement {
  return (
    <div
      className={classNames(
        'flex flex-col items-center justify-center gap-3 bg-gray-dark px-6 py-4 text-center text-white leading-snug',
        'lg:flex-row lg:gap-5 lg:px-8 lg:py-3.5'
      )}
    >
      <span className={classNames('text-sm', 'md:text-base')}>{BANNER.text}</span>
      <a
        href={BANNER.url}
        className={classNames(
          'whitespace-nowrap rounded-3xl bg-primary px-6 py-2 font-bold text-black text-sm',
          'transition-colors duration-300 hover:bg-black hover:text-primary'
        )}
      >
        {BANNER.linkText}
      </a>
    </div>
  );
}
