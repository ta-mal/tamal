import { Icon } from '../../../ui/Icon';

/** What was just saved, said in a panel that stays open: it covers the notices of the page. */
export const Told = ({ says }: { says: string }) => (
  <p className="buy-told" role="status">
    <Icon name="check" />
    {says}
  </p>
);
